package main

import (
	"dccd/irc"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestServerEndToEnd(t *testing.T) {
	dir := t.TempDir()
	a, err := newApp(filepath.Join(dir, "data"), filepath.Join(dir, "dl"))
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(a.routes("hunter2", ""))
	defer srv.Close()
	jar, _ := cookiejar.New(nil)
	c := &http.Client{Jar: jar}

	do := func(method, path, body string, hdr ...string) *http.Response {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		for i := 0; i+1 < len(hdr); i += 2 {
			req.Header.Set(hdr[i], hdr[i+1])
		}
		resp, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}

	get := func(path string) string {
		t.Helper()
		resp, err := c.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return string(b)
	}

	if r := do("GET", "/api/state", ""); r.StatusCode != 401 {
		t.Fatalf("unauthenticated API: %d", r.StatusCode)
	}
	if r := do("GET", "/some/client/route", ""); r.StatusCode != 200 && r.StatusCode != 503 { // 503 until web/ is built
		t.Errorf("SPA fallback: %d", r.StatusCode)
	}
	if r := do("POST", "/login", `{"Password":"wrong"}`); r.StatusCode != 401 {
		t.Fatalf("wrong password: %d", r.StatusCode)
	}
	if r := do("POST", "/login", `{"Password":"hunter2"}`); r.StatusCode != 204 {
		t.Fatalf("login: %d", r.StatusCode)
	}

	// Port 1 on localhost refuses connections; the network just keeps retrying.
	if r := do("PUT", "/api/networks/test", `{"Host":"127.0.0.1","Port":1,"Nick":"me","Channels":[{"Name":"#c"}]}`); r.StatusCode != 200 {
		t.Fatalf("put network: %d", r.StatusCode)
	}
	// IRC passwords are write-only: kept when the browser sends them back empty, cleared on request.
	if r := do("PUT", "/api/networks/acct", `{"Host":"127.0.0.1","Port":1,"Nick":"me","Login":"sasl","SASLUser":"me","SASLPass":"s3cret","NickServPass":"ns","Disabled":true}`); r.StatusCode != 200 {
		t.Fatalf("put network with passwords: %d", r.StatusCode)
	}
	if body := get("/api/state"); strings.Contains(body, "s3cret") || !strings.Contains(body, `"HasSASLPass":true`) {
		t.Errorf("state leaks or loses the saved password: %s", body)
	}
	do("PUT", "/api/networks/acct", `{"Host":"127.0.0.1","Port":1,"Nick":"me2","Login":"sasl","SASLUser":"me","Disabled":true}`)
	if n := a.networks[1]; n.SASLPass != "s3cret" || n.NickServPass != "" {
		t.Errorf("after edit: SASLPass %q (want kept), NickServPass %q (want cleared: not the login method)", n.SASLPass, n.NickServPass)
	}
	// Queuing a pack on a network disconnected by hand connects it again.
	do("POST", "/api/downloads", `{"Network":"acct","Lines":"/msg Bot xdcc send #9"}`)
	if a.networks[1].Disabled || a.irc.Client("acct") == nil {
		t.Errorf("network not reconnected for a new pack: disabled %t", a.networks[1].Disabled)
	}
	do("POST", "/api/downloads/1/remove", "")
	do("DELETE", "/api/networks/acct", "")
	if r := do("PUT", "/api/networks/bad", `{"Host":"","Nick":"me"}`); r.StatusCode != 400 {
		t.Errorf("invalid network accepted: %d", r.StatusCode)
	}
	if r := do("POST", "/api/downloads", `{"Network":"test","Channel":"#d key","Lines":"/msg Bot xdcc send #1\nnonsense\n/msg Bot xdcc send #2"}`); r.StatusCode != 200 {
		t.Fatalf("add downloads: %d", r.StatusCode)
	}
	if c := a.networks[0].Channels; len(c) != 2 || c[1] != (irc.Channel{Name: "#d", Key: "key"}) {
		t.Errorf("bot channel not remembered: %+v", c)
	}
	if r := do("POST", "/api/downloads/1/cancel", "", "Origin", "https://evil.example"); r.StatusCode != 403 {
		t.Errorf("cross-origin write allowed: %d", r.StatusCode)
	}
	if r := do("POST", "/api/downloads/3/remove", ""); r.StatusCode != 200 {
		t.Errorf("remove: %d", r.StatusCode)
	}

	if r := do("PUT", "/api/settings", `{"MaxActive":0,"MaxAttempts":1,"OfferTimeoutSec":1,"StallSec":1,"RetryBaseSec":1}`); r.StatusCode != 400 {
		t.Errorf("zero limit accepted: %d", r.StatusCode)
	}
	if r := do("PUT", "/api/settings", `{"MaxActive":2,"MaxAttempts":5,"OfferTimeoutSec":60,"StallSec":60,"RetryBaseSec":30}`); r.StatusCode != 200 {
		t.Fatalf("put settings: %d", r.StatusCode)
	}
	// Restart from the saved file: network and remaining download survive.
	a.save()
	a.irc.Stop("test")
	b, err := newApp(filepath.Join(dir, "data"), filepath.Join(dir, "dl"))
	if err != nil {
		t.Fatal(err)
	}
	defer b.irc.Stop("test")
	ds := b.q.List()
	if len(b.networks) != 1 || b.networks[0].Channels[0].Name != "#c" || len(ds) != 1 || ds[0].Pack != 1 || ds[0].Bot != "Bot" {
		got, _ := json.Marshal(map[string]any{"nets": b.networks, "dls": ds})
		t.Fatalf("state after restart: %s", got)
	}
	if b.settings.MaxActive != 2 || b.q.MaxActive != 2 {
		t.Errorf("settings after restart: %+v", b.settings)
	}
}

func TestIrcLine(t *testing.T) {
	for in, want := range map[string]string{
		"/msg Bot xdcc send #5": "PRIVMSG Bot :xdcc send #5",
		"/join #chan key":       "JOIN #chan key",
		"PRIVMSG x :raw":        "PRIVMSG x :raw",
		"/msg a b\r\nQUIT":      "PRIVMSG a :bQUIT", // no smuggled second command
	} {
		if got := irc.Line(in); got != want {
			t.Errorf("irc.Line(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestLogKey(t *testing.T) {
	for _, c := range [][3]string{
		{"net", "", "net"},                            // server notice
		{"net", "Bot|01", "net"},                      // private message
		{"net", "#Zombie-Warez", "net #zombie-warez"}, // channel, case-folded
		{"net", "&local", "net &local"},
	} {
		if got := logKey(c[0], c[1]); got != c[2] {
			t.Errorf("logKey(%q, %q) = %q, want %q", c[0], c[1], got, c[2])
		}
	}
}

func TestSameServer(t *testing.T) {
	a := irc.Network{Name: "n", Host: "h", Port: 6697, Nick: "me", Channels: []irc.Channel{{Name: "#a"}}}
	b := a
	b.Channels = []irc.Channel{{Name: "#b"}}
	if !sameServer(a, b) {
		t.Error("channel-only change must not reconnect")
	}
	b.Nick = "other"
	if sameServer(a, b) {
		t.Error("nick change must reconnect")
	}
}

// A reverse proxy publishing the app at https://mydomain/packrate, passing the prefix on or stripping it.
func TestBasePath(t *testing.T) {
	dir := t.TempDir()
	a, err := newApp(filepath.Join(dir, "data"), filepath.Join(dir, "dl"))
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(a.routes("pw", basePath("packrate/")))
	defer srv.Close()
	noRedirect := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	send := func(method, path, body string, hdr ...string) *http.Response {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		for i := 0; i+1 < len(hdr); i += 2 {
			req.Header.Set(hdr[i], hdr[i+1])
		}
		resp, err := noRedirect.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		resp.Header.Set("X-Test-Body", string(b))
		return resp
	}

	if r := send("GET", "/packrate", ""); r.StatusCode != 301 || r.Header.Get("Location") != "/packrate/" {
		t.Errorf("/packrate: %d to %q", r.StatusCode, r.Header.Get("Location"))
	}
	if r := send("GET", "/packrate/", ""); r.StatusCode == 200 && !strings.Contains(r.Header.Get("X-Test-Body"), `<base href="/packrate/">`) {
		t.Error("index.html without <base>")
	}
	r := send("POST", "/packrate/login", `{"Password":"pw"}`)
	var token string
	for _, c := range r.Cookies() {
		if c.Name == "dccd" && c.Path == "/packrate/" {
			token = c.Value
		}
	}
	if r.StatusCode != 204 || token == "" {
		t.Fatalf("login under /packrate: %d, cookies %v", r.StatusCode, r.Cookies())
	}
	cookie := "dccd=" + token
	for _, p := range []string{"/packrate/api/state", "/api/state"} { // prefix kept, prefix stripped
		if r := send("GET", p, "", "Cookie", cookie); r.StatusCode != 200 {
			t.Errorf("GET %s: %d", p, r.StatusCode)
		}
	}
	// The proxy rewrote Host; the browser's Origin matches X-Forwarded-Host.
	if r := send("PUT", "/packrate/api/settings", `{"MaxActive":2,"MaxAttempts":5,"OfferTimeoutSec":60,"StallSec":60,"RetryBaseSec":30}`,
		"Cookie", cookie, "Origin", "https://mydomain", "X-Forwarded-Host", "mydomain"); r.StatusCode != 200 {
		t.Errorf("write through proxy: %d", r.StatusCode)
	}
	if r := send("PUT", "/packrate/api/settings", `{}`, "Cookie", cookie, "Origin", "https://evil.example", "X-Forwarded-Host", "mydomain"); r.StatusCode != 403 {
		t.Errorf("cross-site write through proxy: %d", r.StatusCode)
	}
}
