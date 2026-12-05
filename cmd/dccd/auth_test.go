package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLoginThrottle(t *testing.T) {
	g := newGuard("right", "")
	try := func(addr, pw string) int {
		r := httptest.NewRequest("POST", "/login", strings.NewReader(`{"Password":"`+pw+`"}`))
		r.RemoteAddr = addr
		w := httptest.NewRecorder()
		g.login(w, r)
		return w.Code
	}
	for i := range freeFails {
		if c := try("1.2.3.4:1000", "wrong"); c != 401 {
			t.Fatalf("wrong password %d: %d", i+1, c)
		}
	}
	if c := try("1.2.3.4:1001", "right"); c != 429 {
		t.Fatalf("after %d wrong passwords even the right one must wait: %d", freeFails, c)
	}
	if c := try("5.6.7.8:1000", "right"); c != 204 {
		t.Fatalf("other address blocked too: %d", c)
	}
	// IPv6: the whole /64 counts as one guesser.
	for range freeFails {
		try("[2001:db8:1:2::a]:1", "wrong")
	}
	if c := try("[2001:db8:1:2::b]:1", "right"); c != 429 {
		t.Fatalf("same /64 not throttled: %d", c)
	}
	g.fails["1.2.3.4"].until = time.Now() // wait over
	if c := try("1.2.3.4:1", "right"); c != 204 {
		t.Fatalf("login after the wait: %d", c)
	}
	if g.fails["1.2.3.4"] != nil {
		t.Error("success must reset the count")
	}
}

func TestSessionRefresh(t *testing.T) {
	g := newGuard("pw", "")
	h := http.NewServeMux()
	h.HandleFunc("POST /login", g.login)
	h.HandleFunc("POST /logout", g.logout)
	api := http.NewServeMux()
	api.HandleFunc("GET /api/ping", func(http.ResponseWriter, *http.Request) {})
	api.HandleFunc("POST /api/session/refresh", g.refresh)
	h.Handle("/api/", g.auth(api))

	call := func(method, path, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(`{"Password":"pw"}`))
		if token != "" {
			r.AddCookie(&http.Cookie{Name: "dccd", Value: token})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	cookie := func(w *httptest.ResponseRecorder) string {
		for _, c := range w.Result().Cookies() {
			if c.Name == "dccd" {
				return c.Value
			}
		}
		t.Fatal("no session cookie")
		return ""
	}

	first := cookie(call("POST", "/login", ""))
	second := cookie(call("POST", "/api/session/refresh", first))
	if second == first {
		t.Fatal("refresh must rotate the token")
	}
	if call("GET", "/api/ping", first).Code != 200 || call("GET", "/api/ping", second).Code != 200 {
		t.Fatal("both tokens must work during the grace period")
	}

	g.mu.Lock()
	g.tokens[second].expires = time.Now().Add(-time.Second) // an hour without refresh
	g.mu.Unlock()
	if c := call("GET", "/api/ping", second).Code; c != 401 {
		t.Fatalf("expired session: %d", c)
	}

	third := cookie(call("POST", "/login", ""))
	call("POST", "/logout", third)
	if c := call("GET", "/api/ping", third).Code; c != 401 {
		t.Fatalf("after logout: %d", c)
	}
}
