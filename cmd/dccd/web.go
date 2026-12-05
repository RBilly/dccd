package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"

	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"dccd/irc"
	"dccd/queue"
	"dccd/search"
)

// ui/dist is the React app built from web/ (npm run build). ui/README.md
// keeps the directory embeddable before the first build.
//
//go:embed ui
var uiFS embed.FS

// spa serves the built web UI; unknown paths get index.html so client-side
// routes (e.g. /open?url=irc://...) load the app.
func spa() http.Handler {
	dist, _ := fs.Sub(uiFS, "ui/dist")
	if _, err := fs.Stat(dist, "index.html"); err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "web UI not built: run `npm ci && npm run build` in web/, then rebuild dccd", http.StatusServiceUnavailable)
		})
	}
	files := http.FileServerFS(dist)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if st, err := fs.Stat(dist, name); err != nil || st.IsDir() {
			http.ServeFileFS(w, r, dist, "index.html")
			return
		}
		files.ServeHTTP(w, r)
	})
}

func (a *app) routes(password string) http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /api/state", a.getState)
	m.HandleFunc("GET /api/events", a.events)
	m.HandleFunc("POST /api/downloads", a.addDownloads)
	m.HandleFunc("POST /api/downloads/clear", func(w http.ResponseWriter, r *http.Request) {
		for _, d := range a.q.List() {
			if d.State == queue.Done {
				a.q.Remove(d.ID)
			}
		}
	})
	m.HandleFunc("POST /api/downloads/{id}/{action}", func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.Atoi(r.PathValue("id"))
		switch r.PathValue("action") {
		case "cancel":
			a.q.Cancel(id)
		case "retry":
			a.q.Retry(id)
		case "remove":
			a.q.Remove(id)
		default:
			http.NotFound(w, r)
		}
	})
	m.HandleFunc("PUT /api/networks/{name}", a.putNetwork)
	m.HandleFunc("PUT /api/settings", a.putSettings)
	m.HandleFunc("GET /api/search", a.searchPacks)
	m.HandleFunc("DELETE /api/networks/{name}", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		a.mu.Lock()
		a.networks = slices.DeleteFunc(a.networks, func(n irc.Network) bool { return n.Name == name })
		for k := range a.logs {
			if k == name || strings.HasPrefix(k, name+" ") {
				delete(a.logs, k)
			}
		}
		a.mu.Unlock()
		a.irc.Stop(name)
		a.dirty.Store(true)
		a.hub.publish("network", name)
	})
	m.HandleFunc("POST /api/networks/{name}/command", func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Line string }
		if json.NewDecoder(r.Body).Decode(&body) != nil || ircLine(body.Line) == "" {
			http.Error(w, "empty command", http.StatusBadRequest)
			return
		}
		go a.send(r.PathValue("name"), ircLine(body.Line))
	})

	var loginMu sync.Mutex
	sum := sha256.Sum256([]byte(password))
	root := http.NewServeMux()
	root.HandleFunc("POST /login", func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Password string }
		json.NewDecoder(r.Body).Decode(&body)
		got := sha256.Sum256([]byte(body.Password))
		if subtle.ConstantTimeCompare(got[:], sum[:]) != 1 {
			loginMu.Lock() // one guess per second, total
			time.Sleep(time.Second)
			loginMu.Unlock()
			http.Error(w, "Wrong password", http.StatusUnauthorized)
			return
		}
		b := make([]byte, 32)
		rand.Read(b)
		token := hex.EncodeToString(b)
		a.mu.Lock()
		a.sessions[token] = true
		a.mu.Unlock()
		http.SetCookie(w, &http.Cookie{Name: "dccd", Value: token, Path: "/", MaxAge: 30 * 24 * 3600,
			HttpOnly: true, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https", SameSite: http.SameSiteStrictMode})
		w.WriteHeader(http.StatusNoContent)
	})
	root.HandleFunc("POST /logout", func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie("dccd"); err == nil {
			a.mu.Lock()
			delete(a.sessions, c.Value)
			a.mu.Unlock()
		}
		http.SetCookie(w, &http.Cookie{Name: "dccd", Path: "/", MaxAge: -1})
		w.WriteHeader(http.StatusNoContent)
	})
	root.Handle("/api/", a.auth(m))
	root.Handle("/", spa()) // static app, no secrets; it shows a login screen on 401
	return sameOrigin(root)
}

// auth lets through requests carrying a session cookie from /login.
func (a *app) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie("dccd")
		a.mu.Lock()
		ok := err == nil && a.sessions[c.Value]
		a.mu.Unlock()
		if !ok {
			http.Error(w, "login required", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// sameOrigin rejects cross-site writes (CSRF), on top of the SameSite=Strict cookie.
func sameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if o := r.Header.Get("Origin"); r.Method != http.MethodGet && o != "" {
			if u, err := url.Parse(o); err != nil || u.Host != r.Host {
				http.Error(w, "cross-origin request refused", http.StatusForbidden)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

type networkView struct {
	irc.Network
	Connected   bool
	CurrentNick string   // may differ from Nick after a collision
	Joined      []string // channels we are in right now
}

func (a *app) getState(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	nets := make([]networkView, len(a.networks))
	for i, n := range a.networks {
		nets[i] = networkView{Network: n}
		if c := a.irc.Client(n.Name); c != nil && c.IsConnected() {
			nets[i].Connected, nets[i].CurrentNick, nets[i].Joined = true, c.GetNick(), c.ChannelList()
		}
	}
	logs := map[string][]logEntry{}
	for k, v := range a.logs {
		logs[k] = slices.Clone(v)
	}
	a.mu.Unlock()
	writeJSON(w, map[string]any{"Downloads": a.q.List(), "Networks": nets, "Logs": logs, "Settings": a.settings, "DownloadDir": a.q.Dir})
}

func (a *app) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	rc := http.NewResponseController(w)
	c := a.hub.subscribe()
	defer a.hub.unsubscribe(c)
	keepalive := time.NewTicker(30 * time.Second)
	defer keepalive.Stop()
	fmt.Fprint(w, ": hi\n\n")
	rc.Flush()
	for {
		select {
		case <-r.Context().Done():
			return
		case b := <-c:
			fmt.Fprintf(w, "data: %s\n\n", b)
		case <-keepalive.C: // keeps proxies from timing the stream out
			fmt.Fprint(w, ": ping\n\n")
		}
		if rc.Flush() != nil {
			return
		}
	}
}

// addDownloads takes pasted "/msg Bot xdcc send #12" lines, one per line.
// Name, the expected file name (known from a search), is for single-line requests.
func (a *app) addDownloads(w http.ResponseWriter, r *http.Request) {
	var body struct{ Network, Channel, Lines, Name string }
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if !a.hasNetwork(body.Network) {
		http.Error(w, "unknown network "+body.Network, http.StatusBadRequest)
		return
	}
	var errs []string
	added := 0
	for _, line := range strings.Split(body.Lines, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		bot, pack, err := queue.ParseRequest(line)
		if err != nil {
			errs = append(errs, err.Error())
			continue
		}
		a.q.Add(body.Network, bot, strings.TrimSpace(body.Channel), pack, strings.TrimSpace(body.Name))
		added++
	}
	writeJSON(w, map[string]any{"Added": added, "Errors": errs})
}

func (a *app) putNetwork(w http.ResponseWriter, r *http.Request) {
	var n irc.Network
	if err := json.NewDecoder(r.Body).Decode(&n); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	n.Name = r.PathValue("name")
	if n.Port == 0 {
		n.Port = 6667
		if n.TLS {
			n.Port = 6697
		}
	}
	if n.Name == "" || strings.ContainsAny(n.Name, " /") || n.Host == "" || n.Nick == "" || n.Port < 1 || n.Port > 65535 {
		http.Error(w, "name (no spaces or slashes), host, nick and a valid port are required", http.StatusBadRequest)
		return
	}
	a.mu.Lock()
	var old *irc.Network
	if i := slices.IndexFunc(a.networks, func(x irc.Network) bool { return x.Name == n.Name }); i >= 0 {
		prev := a.networks[i]
		old = &prev
		a.networks[i] = n
	} else {
		a.networks = append(a.networks, n)
	}
	a.mu.Unlock()
	switch {
	case n.Disabled:
		a.irc.Stop(n.Name)
	case old != nil && !old.Disabled && sameServer(*old, n) && a.irc.SetChannels(n.Name, n.Channels):
		// only the channel list changed: joined/parted live, bot queues survive
	default:
		a.irc.Start(n) // (re)connects with the new settings
	}
	a.dirty.Store(true)
	a.hub.publish("network", n.Name)
}

// sameServer reports whether a and b differ at most in channels.
func sameServer(a, b irc.Network) bool {
	a.Channels, b.Channels = nil, nil
	return reflect.DeepEqual(a, b)
}

func (a *app) putSettings(w http.ResponseWriter, r *http.Request) {
	var s settings
	if err := json.NewDecoder(r.Body).Decode(&s); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if min(s.MaxActive, s.MaxAttempts, s.OfferTimeoutSec, s.StallSec, s.RetryBaseSec) < 1 {
		http.Error(w, "Numbers must be 1 or more", http.StatusBadRequest)
		return
	}
	a.mu.Lock()
	a.settings = s
	a.mu.Unlock()
	a.q.Update(s.apply)
	a.dirty.Store(true)
	a.hub.publish("settings", s)
}

// searchClient fetches indexer pages; one slow indexer can't hold a request forever.
var searchClient = &http.Client{Timeout: 20 * time.Second}

// searchPacks proxies a search to xdcc.eu, so the browser never talks to it directly.
func (a *app) searchPacks(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) < 2 {
		http.Error(w, "Type at least 2 characters", http.StatusBadRequest)
		return
	}
	rs, err := search.XdccEU(r.Context(), searchClient, q)
	if err != nil {
		http.Error(w, "xdcc.eu search failed: "+err.Error(), http.StatusBadGateway)
		return
	}
	writeJSON(w, map[string]any{"Results": rs, "Source": "xdcc.eu"})
}

func (a *app) hasNetwork(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.ContainsFunc(a.networks, func(n irc.Network) bool { return n.Name == name })
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
