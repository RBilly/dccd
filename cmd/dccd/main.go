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

	webpush "github.com/SherClockHolmes/webpush-go"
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
	Push      []webpush.Subscription // browsers to notify when a download finishes
}

const logLines = 300

// joinGrace: how long requests wait after connecting for the network's channels
// to be joined. joinSettle: pause between joining a bot's channel and asking it.
var joinGrace, joinSettle = 30 * time.Second, 5 * time.Second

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
	path   string
	q      *queue.Queue
	irc    *irc.Manager
	hub    hub
	dirty  atomic.Bool
	tried  sync.Map // "id file" keys already sent to the poster lookup
	pushed sync.Map // download IDs already announced as finished
	vapid  vapid

	mu       sync.Mutex // guards the fields below
	settings settings
	networks []irc.Network
	logs     map[string][]logEntry
	guard    *guard                 // set by routes
	speeds   map[int][]int64        // bytes/s every speedEvery while transferring, last 10 min; memory only
	subs     []webpush.Subscription // browsers to push "download finished" to
	received map[int]int64          // Received at the last sample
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
			a.sampleSpeeds()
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
	if err := writable(dataDir); err != nil {
		return nil, fmt.Errorf("data folder %s: %w (it must be writable by the user PackRate runs as)", dataDir, err)
	}
	dlDir, err := filepath.Abs(dlDir)
	if err == nil {
		err = writable(dlDir)
	}
	if err != nil {
		return nil, fmt.Errorf("download folder %s: %w (it must be writable by the user PackRate runs as)", dlDir, err)
	}
	a := &app{path: filepath.Join(dataDir, "state.json"), logs: map[string][]logEntry{}}
	st, err := load(a.path)
	if err != nil {
		return nil, fmt.Errorf("loading %s: %w", a.path, err)
	}
	a.settings, a.networks, a.subs = st.Settings, st.Networks, st.Push
	for i := range a.networks { // saved before login methods: the filled-in password tells which
		if n := &a.networks[i]; n.Login == "" && n.SASLUser != "" {
			n.Login = irc.LoginSASL
		} else if n.Login == "" && n.NickServPass != "" {
			n.Login = irc.LoginNickServ
		}
	}
	if a.vapid, err = loadVAPID(dataDir); err != nil {
		return nil, fmt.Errorf("push keys: %w", err)
	}
	a.q = &queue.Queue{
		Dir:  dlDir,
		Send: a.send,
		Online: func(network string) bool {
			if a.irc.Client(network) == nil {
				go a.wake(network) // idle since its last download: a pack wants it again
			}
			return a.irc.Ready(network, joinGrace)
		},
		OnChange: func(d queue.Download) {
			a.dirty.Store(true)
			a.hub.publish("download", d)
			a.findPoster(d)
			if d.State == queue.Done {
				if _, seen := a.pushed.LoadOrStore(d.ID, true); !seen {
					go a.pushDone(d) // not here: the queue is locked
					go a.sleepIfIdle(d.Network)
				}
			}
			if d.State == queue.Removed { // maybe the last pack needing its network; the delay lets XDCC CANCEL out first
				time.AfterFunc(5*time.Second, func() { a.sleepIfIdle(d.Network) })
			}
		},
	}
	a.settings.apply(a.q)
	a.irc = &irc.Manager{OnEvent: a.onIRC}
	a.q.Restore(st.Downloads)
	for _, d := range a.q.List() {
		if d.State == queue.Done {
			a.pushed.Store(d.ID, true) // finished before this run: announced already
		}
		a.findPoster(d)
	}
	// Connect where packs aren't all done (paused and failed ones too); others wait for a pack (Online).
	for _, d := range a.q.List() {
		if d.State != queue.Done {
			a.wake(d.Network)
		}
	}
	return a, nil
}

// sleepIfIdle leaves a network once every pack on it is done or removed
// (paused and failed ones keep it connected). Online wakes it for the next pack.
func (a *app) sleepIfIdle(network string) {
	for _, d := range a.q.List() {
		if d.Network == network && d.State != queue.Done {
			return
		}
	}
	if a.irc.Client(network) == nil {
		return
	}
	a.irc.Stop(network)
	a.forgetLogs(network)
	a.addLog(network, logEntry{From: "*", Text: "Nothing left to download: disconnected. PackRate reconnects for the next pack."})
	a.hub.publish("network", network)
}

// wake reconnects an idle network (not one the user disconnected).
func (a *app) wake(network string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	i := slices.IndexFunc(a.networks, func(n irc.Network) bool { return n.Name == network })
	if i < 0 || a.networks[i].Disabled || a.irc.Client(network) != nil {
		return
	}
	a.irc.Start(a.networks[i])
	go a.hub.publish("network", network)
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
	st := state{Settings: a.settings, Networks: a.networks, Downloads: a.q.List(), Push: a.subs}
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

// send is the queue's way out to IRC. A request joining the bot's channel
// first waits until the server confirms the join, then joinSettle more: bots
// ignore requests from people who aren't in their channel yet, and some only
// accept them after a few seconds there.
func (a *app) send(network string, lines ...string) {
	c := a.irc.Client(network)
	if c == nil || !c.IsConnected() {
		log.Printf("%s not connected, dropped: %q", network, lines) // the queue's timeout retries
		return
	}
	var joins []string
	lines = slices.DeleteFunc(lines, func(l string) bool {
		ch, ok := strings.CutPrefix(l, "JOIN ")
		if ok && !c.IsInChannel(strings.Fields(ch)[0]) {
			joins = append(joins, l)
		}
		return ok
	})
	if len(joins) > 0 {
		if !a.sendRaw(network, c, joins...) {
			return
		}
		deadline := time.Now().Add(15 * time.Second)
		for _, l := range joins {
			for ch := strings.Fields(l[len("JOIN "):])[0]; !c.IsInChannel(ch) && time.Now().Before(deadline); {
				time.Sleep(200 * time.Millisecond)
			}
		}
		time.Sleep(joinSettle)
	}
	if len(lines) > 0 {
		a.sendRaw(network, c, lines...)
	}
}

// sendRaw sends lines and shows them in the console.
func (a *app) sendRaw(network string, c *girc.Client, lines ...string) bool {
	if err := c.Cmd.SendRaw(lines...); err != nil {
		log.Printf("%s: %v", network, err)
		return false
	}
	for _, l := range lines {
		e := logEntry{Text: strings.ReplaceAll(l, "\x01", "")} // CTCP markers
		if strings.HasPrefix(e.Text, "PRIVMSG ") {
			e.To, e.Text, _ = strings.Cut(e.Text[len("PRIVMSG "):], " :")
		}
		a.addLog(network, e)
	}
	return true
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

// forgetLogs drops a network's console history (server and channels):
// it isn't kept once the network is disconnected on purpose.
func (a *app) forgetLogs(network string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for k := range a.logs {
		if k == network || strings.HasPrefix(k, network+" ") {
			delete(a.logs, k)
		}
	}
}

func (a *app) onIRC(network string, e girc.Event) {
	if e.IsFromUser() {
		a.q.Incoming(network, e.Source.Name, girc.StripRaw(e.Last())) // no colors/bold/CTCP markers
	}
	switch e.Command {
	case girc.CONNECTED:
		a.q.Kick()                          // downloads held back while the network was down can go now
		time.AfterFunc(joinGrace, a.q.Kick) // even if a required channel never let us in
		a.hub.publish("network", network)
		a.mu.Lock()
		ran := 0
		if i := slices.IndexFunc(a.networks, func(n irc.Network) bool { return n.Name == network }); i >= 0 {
			ran = len(a.networks[i].Commands)
		}
		a.mu.Unlock()
		if ran > 0 { // not the commands themselves: they often hold a password
			a.addLog(network, logEntry{From: "*", Text: fmt.Sprintf("Sent %d connect command(s)", ran)})
		}
	case girc.DISCONNECTED:
		a.hub.publish("network", network)
	case girc.JOIN, girc.PART, girc.KICK: // our channel list may have changed
		if c := a.irc.Client(network); c != nil && e.Source != nil && strings.EqualFold(e.Source.Name, c.GetNick()) {
			a.hub.publish("network", network)
			a.q.Kick() // a required channel may have been the last thing missing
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

const speedEvery, speedSamples = 5 * time.Second, 120 // 10 minutes of history per transfer

// sampleSpeeds records each running transfer's speed since the last call (every
// speedEvery), for the chart in a download's details, and sends the latest to the page
// as each transfer's live speed. Transfers that stopped lose theirs.
func (a *app) sampleSpeeds() {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.speeds == nil {
		a.speeds, a.received = map[int][]int64{}, map[int]int64{}
	}
	running, latest := map[int]bool{}, map[int]int64{}
	defer func() { a.hub.publish("speeds", latest) }() // sent even when empty: a heartbeat for proxies too
	for _, d := range a.q.List() {
		if d.State != queue.Transferring {
			continue
		}
		running[d.ID] = true
		if prev, ok := a.received[d.ID]; ok && d.Received >= prev {
			s := append(a.speeds[d.ID], (d.Received-prev)*int64(time.Second)/int64(speedEvery))
			a.speeds[d.ID] = s[max(0, len(s)-speedSamples):]
			latest[d.ID] = s[len(s)-1]
		}
		a.received[d.ID] = d.Received
	}
	for id := range a.received {
		if !running[id] {
			delete(a.received, id)
			delete(a.speeds, id)
		}
	}
}
