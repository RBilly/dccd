package main

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"

	"dccd/queue"
)

// A finished download is pushed, signed and encrypted, to each subscription;
// one the push service says is gone (410) is dropped.
func TestPushDone(t *testing.T) {
	got := make(chan *http.Request, 1)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r
		w.WriteHeader(http.StatusGone)
	}))
	defer srv.Close()
	saved := http.DefaultTransport
	http.DefaultTransport = srv.Client().Transport
	defer func() { http.DefaultTransport = saved }()

	dir := t.TempDir()
	a, err := newApp(filepath.Join(dir, "data"), filepath.Join(dir, "dl"))
	if err != nil {
		t.Fatal(err)
	}
	browser, _ := ecdh.P256().GenerateKey(rand.Reader)
	auth := make([]byte, 16)
	rand.Read(auth)
	b64 := base64.RawURLEncoding.EncodeToString
	sub := webpush.Subscription{Endpoint: srv.URL + "/push/1", Keys: webpush.Keys{P256dh: b64(browser.PublicKey().Bytes()), Auth: b64(auth)}}
	a.setSub(sub, true)

	a.pushDone(queue.Download{ID: 3, File: "a.mkv", State: queue.Done})
	select {
	case r := <-got:
		if r.Header.Get("Content-Encoding") != "aes128gcm" || !strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") {
			t.Errorf("not an encrypted, signed push: %v", r.Header)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no push sent")
	}
	for range 50 {
		a.mu.Lock()
		n := len(a.subs)
		a.mu.Unlock()
		if n == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Error("subscription the push service called gone was kept")
}
