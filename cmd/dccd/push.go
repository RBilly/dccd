package main

// Web Push: "download finished" notifications that reach a phone even when
// PackRate isn't open. Phones freeze pages in the background, so the page's own
// notifications only work while it's on screen; a push goes through the
// browser maker's push service (FCM for Chrome on Android) instead. Payloads are
// end-to-end encrypted to the browser; the push service only sees ciphertext.

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	webpush "github.com/SherClockHolmes/webpush-go"

	"dccd/queue"
)

// vapid is the server's key pair for signing pushes, made on first run.
type vapid struct{ Private, Public string }

func loadVAPID(dataDir string) (vapid, error) {
	path := filepath.Join(dataDir, "vapid.json")
	var v vapid
	b, err := os.ReadFile(path)
	if err == nil {
		return v, json.Unmarshal(b, &v)
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return v, err
	}
	if v.Private, v.Public, err = webpush.GenerateVAPIDKeys(); err != nil {
		return v, err
	}
	b, _ = json.Marshal(v)
	return v, os.WriteFile(path, b, 0o600)
}

// pushDone tells every subscribed browser that d finished. Browsers that
// unsubscribed (404/410 from the push service) are forgotten.
func (a *app) pushDone(d queue.Download) {
	running := 0 // for the app icon's badge
	for _, o := range a.q.List() {
		if o.State == queue.Transferring {
			running++
		}
	}
	payload, _ := json.Marshal(map[string]any{
		"title": "Download finished", "body": cmp.Or(d.File, fmt.Sprintf("Pack #%d", d.Pack)), "tag": fmt.Sprint("download-", d.ID), "icon": d.Poster,
		"running": running,
	})
	a.mu.Lock()
	subs := slices.Clone(a.subs)
	a.mu.Unlock()
	for _, s := range subs {
		go func() {
			r, err := webpush.SendNotification(payload, &s, &webpush.Options{
				Subscriber: "dccd@localhost", VAPIDPublicKey: a.vapid.Public, VAPIDPrivateKey: a.vapid.Private,
				TTL: 24 * 3600, Urgency: webpush.UrgencyHigh,
			})
			if err != nil {
				log.Printf("push: %v", err)
				return
			}
			r.Body.Close()
			if r.StatusCode == http.StatusNotFound || r.StatusCode == http.StatusGone {
				a.setSub(s, false)
			} else if r.StatusCode >= 300 {
				log.Printf("push: %s", r.Status)
			}
		}()
	}
}

// setSub adds or removes a browser's subscription (matched by endpoint).
func (a *app) setSub(s webpush.Subscription, on bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.subs = slices.DeleteFunc(a.subs, func(x webpush.Subscription) bool { return x.Endpoint == s.Endpoint })
	if on {
		a.subs = append(a.subs, s)
	}
	a.dirty.Store(true)
}

func (a *app) pushRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/push", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]string{"Key": a.vapid.Public})
	})
	sub := func(on bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			var s webpush.Subscription
			if err := json.NewDecoder(r.Body).Decode(&s); err != nil || !strings.HasPrefix(s.Endpoint, "https://") || (on && (s.Keys.Auth == "" || s.Keys.P256dh == "")) {
				http.Error(w, "not a push subscription", http.StatusBadRequest)
				return
			}
			a.setSub(s, on)
		}
	}
	m.HandleFunc("POST /api/push", sub(true))
	m.HandleFunc("DELETE /api/push", sub(false))
}
