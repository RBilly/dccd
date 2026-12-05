package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"
)

const (
	sessionTTL  = time.Hour        // a session ends this long after its last refresh
	rotateGrace = time.Minute      // a replaced token keeps working this long (requests in flight, other tabs)
	freeFails   = 3                // wrong passwords from one address before it has to wait
	maxWait     = 15 * time.Minute // longest wait after repeated wrong passwords
)

// session outlives its tokens: each refresh issues a new token for the same session.
type session struct{ expires time.Time }

type failures struct {
	n           int
	until, last time.Time
}

// guard handles the password, login throttling and sessions. Sessions live in
// memory, so a restart logs everyone out; downloads don't depend on them.
type guard struct {
	sum        [32]byte
	cookiePath string // "/" or "/packrate/": the session cookie only goes to this app

	mu     sync.Mutex
	tokens map[string]*session
	fails  map[string]*failures // by clientKey
}

func newGuard(password, base string) *guard {
	return &guard{cookiePath: base + "/", sum: sha256.Sum256([]byte(password)), tokens: map[string]*session{}, fails: map[string]*failures{}}
}

type sessionKey struct{}

// clientKey identifies who is guessing: the IP, or its /64 for IPv6 (one host usually owns the whole /64).
// ponytail: behind a reverse proxy every client shares the proxy's address; trust X-Forwarded-For only if that becomes a problem.
func clientKey(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if ip := net.ParseIP(host); ip != nil && ip.To4() == nil {
		return ip.Mask(net.CIDRMask(64, 128)).String()
	}
	return host
}

func (g *guard) login(w http.ResponseWriter, r *http.Request) {
	var body struct{ Password string }
	json.NewDecoder(r.Body).Decode(&body)
	got := sha256.Sum256([]byte(body.Password))
	key, now := clientKey(r), time.Now()

	g.mu.Lock() // held across check, compare and count so parallel guesses can't slip past the limit
	defer g.mu.Unlock()
	f := g.fails[key]
	if f != nil && now.Before(f.until) {
		secs := int(f.until.Sub(now).Seconds()) + 1
		w.Header().Set("Retry-After", fmt.Sprint(secs))
		http.Error(w, fmt.Sprintf("Too many wrong passwords. Try again in %s.", wait(secs)), http.StatusTooManyRequests)
		return
	}
	if subtle.ConstantTimeCompare(got[:], g.sum[:]) != 1 {
		if f == nil {
			f = &failures{}
			g.fails[key] = f
		}
		f.n++
		f.last = now
		if f.n >= freeFails {
			f.until = now.Add(min(time.Second<<min(f.n-freeFails, 20), maxWait))
		}
		for k, x := range g.fails { // forget addresses that stopped trying
			if now.Sub(x.last) > 2*maxWait {
				delete(g.fails, k)
			}
		}
		http.Error(w, "Wrong password", http.StatusUnauthorized)
		return
	}
	delete(g.fails, key)
	for t, s := range g.tokens {
		if now.After(s.expires) {
			delete(g.tokens, t)
		}
	}
	g.setSession(w, r, g.issue(&session{expires: now.Add(sessionTTL)}))
}

func wait(secs int) string {
	switch {
	case secs == 1:
		return "1 second"
	case secs < 120:
		return fmt.Sprintf("%d seconds", secs)
	}
	return fmt.Sprintf("%d minutes", (secs+59)/60)
}

// issue creates a token for s. Called with g.mu held.
func (g *guard) issue(s *session) string {
	b := make([]byte, 32)
	rand.Read(b)
	t := hex.EncodeToString(b)
	g.tokens[t] = s
	return t
}

func (g *guard) setSession(w http.ResponseWriter, r *http.Request, token string) {
	http.SetCookie(w, &http.Cookie{Name: "dccd", Value: token, Path: g.cookiePath, MaxAge: int(sessionTTL.Seconds()),
		HttpOnly: true, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https", SameSite: http.SameSiteStrictMode})
	w.WriteHeader(http.StatusNoContent)
}

// refresh extends the session by sessionTTL under a new token; the page calls it while in use.
func (g *guard) refresh(w http.ResponseWriter, r *http.Request) {
	s := r.Context().Value(sessionKey{}).(*session)
	old, _ := r.Cookie("dccd")
	g.mu.Lock()
	s.expires = time.Now().Add(sessionTTL)
	t := g.issue(s)
	g.mu.Unlock()
	time.AfterFunc(rotateGrace, func() {
		g.mu.Lock()
		delete(g.tokens, old.Value)
		g.mu.Unlock()
	})
	g.setSession(w, r, t)
}

func (g *guard) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie("dccd"); err == nil {
		g.mu.Lock()
		if s := g.tokens[c.Value]; s != nil {
			s.expires = time.Time{}
			for t, x := range g.tokens {
				if x == s {
					delete(g.tokens, t)
				}
			}
		}
		g.mu.Unlock()
	}
	http.SetCookie(w, &http.Cookie{Name: "dccd", Path: g.cookiePath, MaxAge: -1})
	w.WriteHeader(http.StatusNoContent)
}

// alive reports whether s hasn't expired or been logged out.
func (g *guard) alive(s *session) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return time.Now().Before(s.expires)
}

// auth lets through requests with a live session and puts it in the context.
func (g *guard) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var s *session
		if c, err := r.Cookie("dccd"); err == nil {
			g.mu.Lock()
			s = g.tokens[c.Value]
			g.mu.Unlock()
		}
		if s == nil || !g.alive(s) {
			http.Error(w, "login required", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), sessionKey{}, s)))
	})
}

// secureHeaders keeps other sites from framing the app and limits what the page may load.
func secureHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data: https://m.media-amazon.com; "+
			"style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
		h.Set("X-Frame-Options", "DENY")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}
