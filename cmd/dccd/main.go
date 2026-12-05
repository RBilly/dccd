// Command dccd is a headless XDCC download manager with a web UI.
//
// Environment: DCCD_PASSWORD (required), DCCD_ADDR (:8080),
// DCCD_DATA (./data, holds state.json), DCCD_DOWNLOADS (./downloads),
// DCCD_TLS_CERT + DCCD_TLS_KEY (PEM files; serve HTTPS instead of HTTP),
// DCCD_BASE_PATH (e.g. /packrate when a reverse proxy publishes it there).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/lrstanley/girc"

	"dccd/irc"
	"dccd/queue"
	"dccd/search"
)

type settings struct {
	MaxActive       int
	MaxAttempts     int
	OfferTimeoutSec int
	StallSec        int
	RetryBaseSec    int
}

// apply copies s into the queue's live settings.
func (s settings) apply(q *queue.Queue) {
	q.MaxActive, q.MaxAttempts = s.MaxActive, s.MaxAttempts
	q.OfferTimeout = time.Duration(s.OfferTimeoutSec) * time.Second
	q.Stall = time.Duration(s.StallSec) * time.Second
	q.RetryBase = time.Duration(s.RetryBaseSec) * time.Second
}

// state is everything persisted to state.json.
type state struct {
	Settings  settings
	Networks  []irc.Network
	Downloads []queue.Download
}

const logLines = 300

// version is set at build time: -ldflags "-X main.version=1.2.3".
var version = "dev"

// logEntry is one console line. From is "" for what we sent and "*" for
// server/client notices; otherwise it's the nick that sent Text to us.
type logEntry struct {
	Time     time.Time
	From, To string
	Text     string
}

type app struct {
	path  string
	q     *queue.Queue
	irc   *irc.Manager
	hub   hub
	dirty atomic.Bool
	tried sync.Map // "id file" keys already sent to the poster lookup

	mu       sync.Mutex // guards the fields below
	settings settings
	networks []irc.Network
	logs     map[string][]logEntry
	guard    *guard // set by routes
}

func main() {
	password := os.Getenv("DCCD_PASSWORD")
	if password == "" {
		log.Fatal("DCCD_PASSWORD must be set")
	}
	a, err := newApp(env("DCCD_DATA", "data"), env("DCCD_DOWNLOADS", "downloads"))
	if err != nil {
		log.Fatal(err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		for range time.Tick(5 * time.Second) {
			if a.dirty.Swap(false) {
				a.save()
			}
		}
	}()

	srv := &http.Server{Addr: env("DCCD_ADDR", ":8080"), Handler: a.routes(password, basePath(os.Getenv("DCCD_BASE_PATH")))}
	cert, key := os.Getenv("DCCD_TLS_CERT"), os.Getenv("DCCD_TLS_KEY")
	go func() {
		log.Printf("dccd %s listening on %s (TLS: %t)", version, srv.Addr, cert != "")
		var err error
		if cert != "" {
			err = srv.ListenAndServeTLS(cert, key)
		} else {
			err = srv.ListenAndServe()
		}
		if !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	srv.Shutdown(shutdown)
	a.save()
}

// newApp loads dataDir/state.json and starts the queue and IRC networks.
// Files are downloaded into dlDir (DCCD_DOWNLOADS).
func newApp(dataDir, dlDir string) (*app, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, err
	}
	dlDir, err := filepath.Abs(dlDir)
	if err == nil {
		err = writable(dlDir)
	}
	if err != nil {
		return nil, fmt.Errorf("download folder %s: %w", dlDir, err)
	}
	a := &app{path: filepath.Join(dataDir, "state.json"), logs: map[string][]logEntry{}}
	st, err := load(a.path)
	if err != nil {
		return nil, fmt.Errorf("loading %s: %w", a.path, err)
	}
	a.settings, a.networks = st.Settings, st.Networks
	a.q = &queue.Queue{
		Dir:  dlDir,
		Send: a.send,
		Online: func(network string) bool {
			c := a.irc.Client(network)
			return c != nil && c.IsConnected()
		},
		OnChange: func(d queue.Download) {
			a.dirty.Store(true)
			a.hub.publish("download", d)
			a.findPoster(d)
		},
	}
	a.settings.apply(a.q)
	a.irc = &irc.Manager{OnEvent: a.onIRC}
	a.q.Restore(st.Downloads)
	for _, d := range a.q.List() {
		a.findPoster(d)
	}
	for _, n := range a.networks {
		if !n.Disabled {
			a.irc.Start(n)
		}
	}
	return a, nil
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func load(path string) (state, error) {
	st := state{}
	b, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return st, err
	}
	if err == nil {
		if err := json.Unmarshal(b, &st); err != nil {
			return st, err
		}
	}
	s := &st.Settings
	for _, f := range []struct {
		v   *int
		def int
	}{{&s.MaxActive, 3}, {&s.MaxAttempts, 5}, {&s.OfferTimeoutSec, 120}, {&s.StallSec, 120}, {&s.RetryBaseSec, 30}} {
		if *f.v <= 0 {
			*f.v = f.def
		}
	}
	return st, nil
}

// save writes state.json atomically so a crash mid-write can't lose the queue.
func (a *app) save() {
	a.mu.Lock()
	st := state{Settings: a.settings, Networks: a.networks, Downloads: a.q.List()}
	b, err := json.MarshalIndent(st, "", "  ")
	a.mu.Unlock()
	if err == nil {
		tmp := a.path + ".tmp"
		if err = os.WriteFile(tmp, b, 0o600); err == nil {
			err = os.Rename(tmp, a.path)
		}
	}
	if err != nil {
		log.Printf("saving state: %v", err)
		a.dirty.Store(true) // try again next tick
	}
}

// findPoster looks up a poster for d once its file name is known, once per
// name per run. Runs in the background: the queue is locked in OnChange.
func (a *app) findPoster(d queue.Download) {
	if d.File == "" || d.Poster != "" || d.State == queue.Removed {
		return
	}
	if _, done := a.tried.LoadOrStore(fmt.Sprint(d.ID, " ", d.File), true); done {
		return
	}
	go func() {
		url, err := search.Poster(context.Background(), searchClient, d.File)
		if err != nil {
			log.Printf("poster for %s: %v", d.File, err)
		}
		if url != "" {
			a.q.SetPoster(d.ID, url)
		}
	}()
}

// send is the queue's way out to IRC.
func (a *app) send(network string, lines ...string) {
	c := a.irc.Client(network)
	if c == nil || !c.IsConnected() {
		log.Printf("%s not connected, dropped: %q", network, lines) // the queue's timeout retries
		return
	}
	// The queue joins a download's channel before each request; skip it if we're already there.
	lines = slices.DeleteFunc(lines, func(l string) bool {
		ch, ok := strings.CutPrefix(l, "JOIN ")
		return ok && !strings.Contains(ch, " ") && c.IsInChannel(ch)
	})
	if len(lines) == 0 {
		return
	}
	if err := c.Cmd.SendRaw(lines...); err != nil {
		log.Printf("%s: %v", network, err)
		return
	}
	for _, l := range lines {
		e := logEntry{Text: strings.ReplaceAll(l, "\x01", "")} // CTCP markers
		if strings.HasPrefix(e.Text, "PRIVMSG ") {
			e.To, e.Text, _ = strings.Cut(e.Text[len("PRIVMSG "):], " :")
		}
		a.addLog(network, e)
	}
}

// logKey picks the history an entry belongs to: "network" for server notices
// and private messages, "network #channel" for each channel. Separate
// histories keep a busy channel from pushing bot replies out.
func logKey(network, to string) string {
	if girc.IsValidChannel(to) {
		return network + " " + strings.ToLower(to)
	}
	return network
}

func (a *app) addLog(network string, e logEntry) {
	e.Time = time.Now()
	key := logKey(network, e.To)
	a.mu.Lock()
	l := append(a.logs[key], e)
	a.logs[key] = l[max(0, len(l)-logLines):]
	a.mu.Unlock()
	a.hub.publish("log", map[string]any{"Key": key, "Entry": e})
}

func (a *app) onIRC(network string, e girc.Event) {
	if e.IsFromUser() {
		a.q.Incoming(network, e.Source.Name, girc.StripRaw(e.Last())) // no colors/bold/CTCP markers
	}
	switch e.Command {
	case girc.CONNECTED:
		a.q.Kick() // downloads held back while the network was down can go now
		a.hub.publish("network", network)
	case girc.DISCONNECTED:
		a.hub.publish("network", network)
	case girc.JOIN, girc.PART, girc.KICK: // our channel list may have changed
		if c := a.irc.Client(network); c != nil && e.Source != nil && strings.EqualFold(e.Source.Name, c.GetNick()) {
			a.hub.publish("network", network)
		}
	}
	switch line, ok := e.Pretty(); {
	case e.IsFromUser() || e.IsFromChannel():
		a.addLog(network, logEntry{From: e.Source.Name, To: e.Params[0], Text: girc.StripRaw(e.Last())})
	case ok:
		to := "" // joins, parts, modes and topics belong to their channel
		if len(e.Params) > 0 && girc.IsValidChannel(e.Params[0]) {
			to = e.Params[0]
		}
		if to == "" && (e.Command == girc.QUIT || e.Command == girc.NICK) {
			return // other users quitting/renaming: noise from every shared channel
		}
		a.addLog(network, logEntry{From: "*", To: to, Text: line})
	}
}

// ircLine turns console input into a raw IRC line: "/msg bot hi" -> "PRIVMSG bot :hi",
// "/join #c" -> "JOIN #c"; anything without a leading slash is sent raw.
func ircLine(s string) string {
	s = strings.TrimSpace(strings.NewReplacer("\r", "", "\n", "").Replace(s))
	if !strings.HasPrefix(s, "/") {
		return s
	}
	cmd, rest, _ := strings.Cut(s[1:], " ")
	if strings.EqualFold(cmd, "msg") {
		target, text, _ := strings.Cut(rest, " ")
		return "PRIVMSG " + target + " :" + text
	}
	return strings.TrimSpace(strings.ToUpper(cmd) + " " + rest)
}

// hub fans events out to every open /api/events stream.
type hub struct {
	mu   sync.Mutex
	subs map[chan []byte]bool
}

func (h *hub) publish(kind string, v any) {
	b, err := json.Marshal(map[string]any{"kind": kind, "data": v})
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.subs {
		select {
		case c <- b:
		default: // slow client: it reloads full state when it reconnects
		}
	}
}

func (h *hub) subscribe() chan []byte {
	c := make(chan []byte, 256)
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.subs == nil {
		h.subs = map[chan []byte]bool{}
	}
	h.subs[c] = true
	return c
}

func (h *hub) unsubscribe(c chan []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.subs, c)
}

// writable creates dir if needed and checks files can be written in it.
func writable(dir string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".dccd-check-*")
	if err != nil {
		return err
	}
	f.Close()
	return os.Remove(f.Name())
}
