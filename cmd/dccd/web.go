package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"html"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"reflect"
	"slices"
	"strconv"
	"strings"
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
// routes (e.g. /open?url=irc://...) load the app. index.html gets a <base>
// tag for base (e.g. "/packrate"): the page uses relative URLs, so it works
// under whatever path a reverse proxy publishes it.
func spa(base string) http.Handler {
	dist, _ := fs.Sub(uiFS, "ui/dist")
	page, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "web UI not built: run `npm ci && npm run build` in web/, then rebuild dccd", http.StatusServiceUnavailable)
		})
	}
	page = bytes.Replace(page, []byte("<head>"), []byte(`<head><base href="`+html.EscapeString(base)+`/">`), 1)
	files := http.FileServerFS(dist)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if st, err := fs.Stat(dist, name); err != nil || st.IsDir() || name == "index.html" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache") // new builds load new asset names
			w.Write(page)
			return
		}
		if name == "manifest.webmanifest" {
			w.Header().Set("Content-Type", "application/manifest+json") // not in every OS's MIME table
		}
		files.ServeHTTP(w, r)
	})
}

// underBase serves h at base ("/packrate"): /packrate/x reaches h as /x.
// Requests without the prefix pass through unchanged, for proxies that strip it.
func underBase(base string, h http.Handler) http.Handler {
	if base == "" {
		return h
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch p := r.URL.Path; {
		case p == base:
			http.Redirect(w, r, base+"/", http.StatusMovedPermanently)
			return
		case strings.HasPrefix(p, base+"/"):
			r2 := new(http.Request)
			*r2 = *r
			u := *r.URL
			u.Path, u.RawPath = p[len(base):], ""
			r2.URL = &u
			r = r2
		}
		h.ServeHTTP(w, r)
	})
}

// basePath normalizes DCCD_BASE_PATH: "packrate/" -> "/packrate", "/" -> "".
func basePath(s string) string {
	s = strings.Trim(s, "/")
	if s == "" {
		return ""
	}
	return "/" + s
}

func (a *app) routes(password, base string) http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /api/state", a.getState)
	m.HandleFunc("GET /api/events", a.events)
	a.pushRoutes(m)
	m.HandleFunc("GET /api/disk", func(w http.ResponseWriter, r *http.Request) {
		free, err := diskFree(a.q.Dir)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]uint64{"Free": free})
	})
	m.HandleFunc("POST /api/downloads", a.addDownloads)
	m.HandleFunc("POST /api/downloads/clear", func(w http.ResponseWriter, r *http.Request) {
		for _, d := range a.q.List() {
			if d.State == queue.Done {
				a.q.Remove(d.ID)
			}
		}
	})
	m.HandleFunc("GET /api/downloads/{id}/speeds", func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.Atoi(r.PathValue("id"))
		a.mu.Lock()
		s := slices.Clone(a.speeds[id])
		a.mu.Unlock()
		writeJSON(w, map[string]any{"EverySec": int(speedEvery / time.Second), "Samples": s})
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
		if json.NewDecoder(r.Body).Decode(&body) != nil || irc.Line(body.Line) == "" {
			http.Error(w, "empty command", http.StatusBadRequest)
			return
		}
		name := r.PathValue("name")
		if a.irc.Client(name) == nil {
			a.wake(name)
			http.Error(w, name+" is connecting now; send it again in a moment", http.StatusConflict)
			return
		}
		go a.send(name, irc.Line(body.Line))
	})

	g := newGuard(password, base)
	a.guard = g
	m.HandleFunc("POST /api/session/refresh", g.refresh)
	root := http.NewServeMux()
	root.HandleFunc("POST /login", g.login)
	root.HandleFunc("POST /logout", g.logout)
	root.Handle("/api/", g.auth(m))
	root.Handle("/", spa(base)) // static app, no secrets; it shows a login screen on 401
	return secureHeaders(sameOrigin(underBase(base, root)))
}

// sameOrigin rejects cross-site writes (CSRF), on top of the SameSite=Strict cookie.
func sameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if o := r.Header.Get("Origin"); r.Method != http.MethodGet && o != "" {
			if u, err := url.Parse(o); err != nil || (u.Host != r.Host && u.Host != r.Header.Get("X-Forwarded-Host")) {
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
	Idle        bool     // enabled but left: nothing to download; reconnects for the next pack
	CurrentNick string   // may differ from Nick after a collision
	Joined      []string // channels we are in right now
	// Saved IRC passwords never go back to the browser; it only learns whether one is set.
	HasSASLPass, HasNickServPass, HasServerPass bool
}

func (a *app) getState(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	nets := make([]networkView, len(a.networks))
	for i, n := range a.networks {
		nets[i] = networkView{Network: n, HasSASLPass: n.SASLPass != "", HasNickServPass: n.NickServPass != "", HasServerPass: n.ServerPass != ""}
		nets[i].SASLPass, nets[i].NickServPass, nets[i].ServerPass = "", "", ""
		c := a.irc.Client(n.Name)
		nets[i].Idle = c == nil && !n.Disabled
		if c != nil && c.IsConnected() {
			nets[i].Connected, nets[i].CurrentNick, nets[i].Joined = true, c.GetNick(), c.ChannelList()
		}
	}
	logs := map[string][]logEntry{}
	for k, v := range a.logs {
		logs[k] = slices.Clone(v)
	}
	a.mu.Unlock()
	writeJSON(w, map[string]any{"Downloads": a.q.List(), "Networks": nets, "Logs": logs, "Settings": a.settings, "DownloadDir": a.q.Dir, "Version": version})
}

func (a *app) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no") // nginx would otherwise hold events back
	rc := http.NewResponseController(w)
	s := r.Context().Value(sessionKey{}).(*session)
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
		// Ending the stream when the session does makes the page notice it's logged out.
		if rc.Flush() != nil || !a.guard.alive(s) {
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
	if added > 0 {
		a.rememberChannel(body.Network, body.Channel)
		// Asking for a pack is asking to connect: right away, not once a download slot
		// frees up, and even to a network that was disconnected by hand.
		a.mu.Lock()
		if i := slices.IndexFunc(a.networks, func(n irc.Network) bool { return n.Name == body.Network }); i >= 0 && a.networks[i].Disabled {
			a.networks[i].Disabled = false
			a.dirty.Store(true)
		}
		a.mu.Unlock()
		a.wake(body.Network)
	}
	writeJSON(w, map[string]any{"Added": added, "Errors": errs})
}

// rememberChannel adds ch ("#chan" or "#chan key"), where a bot was found listening,
// to the network's bot channels so it's joined on every connect from now on.
func (a *app) rememberChannel(network, ch string) {
	name, key, _ := strings.Cut(strings.TrimSpace(ch), " ")
	if name == "" {
		return
	}
	a.mu.Lock()
	i := slices.IndexFunc(a.networks, func(n irc.Network) bool { return n.Name == network })
	if i < 0 || slices.ContainsFunc(slices.Concat(a.networks[i].JoinFirst, a.networks[i].Channels), func(c irc.Channel) bool { return strings.EqualFold(c.Name, name) }) {
		a.mu.Unlock()
		return
	}
	n := &a.networks[i]
	n.Channels = append(slices.Clone(n.Channels), irc.Channel{Name: name, Key: strings.TrimSpace(key)})
	first, bots := n.JoinFirst, n.Channels
	a.mu.Unlock()
	a.irc.SetChannels(network, first, bots)
	a.dirty.Store(true)
	a.hub.publish("network", network)
}

func (a *app) putNetwork(w http.ResponseWriter, r *http.Request) {
	// Passwords left empty keep the saved ones (the browser never sees them); Forget* clears them.
	var body struct {
		irc.Network
		ForgetSASLPass, ForgetNickServPass, ForgetServerPass bool
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	n := body.Network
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
	switch n.Login {
	case "", irc.LoginSASL, irc.LoginPass, irc.LoginNickServ, irc.LoginNickServCmd:
	default:
		http.Error(w, "unknown login method", http.StatusBadRequest)
		return
	}
	a.mu.Lock()
	var old *irc.Network
	if i := slices.IndexFunc(a.networks, func(x irc.Network) bool { return x.Name == n.Name }); i >= 0 {
		prev := a.networks[i]
		old = &prev
		if n.SASLPass == "" && !body.ForgetSASLPass {
			n.SASLPass = prev.SASLPass
		}
		if n.NickServPass == "" && !body.ForgetNickServPass {
			n.NickServPass = prev.NickServPass
		}
		if n.ServerPass == "" && !body.ForgetServerPass {
			n.ServerPass = prev.ServerPass
		}
		onlyLoginSecrets(&n)
		a.networks[i] = n
	} else {
		onlyLoginSecrets(&n)
		a.networks = append(a.networks, n)
	}
	a.mu.Unlock()
	switch {
	case n.Disabled:
		a.irc.Stop(n.Name)
	case old != nil && !old.Disabled && sameServer(*old, n) && a.irc.SetChannels(n.Name, n.JoinFirst, n.Channels):
		// only the channel list changed: joined/parted live, bot queues survive
	default:
		a.irc.Start(n) // (re)connects with the new settings
	}
	a.dirty.Store(true)
	a.hub.publish("network", n.Name)
}

// sameServer reports whether a and b differ at most in channels.
// onlyLoginSecrets forgets the passwords of login methods n doesn't use.
func onlyLoginSecrets(n *irc.Network) {
	if n.Login != irc.LoginSASL {
		n.SASLUser, n.SASLPass = "", ""
	}
	if n.Login != irc.LoginPass {
		n.ServerPass = ""
	}
	if n.Login != irc.LoginNickServ && n.Login != irc.LoginNickServCmd {
		n.NickServPass = ""
	}
}

func sameServer(a, b irc.Network) bool {
	a.Channels, b.Channels, a.JoinFirst, b.JoinFirst = nil, nil, nil, nil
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
