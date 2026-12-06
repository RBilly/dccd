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

	"dccd/irc"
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

// A network whose packs are all done is left; a pack for it reconnects it.
func TestIdleNetwork(t *testing.T) {
	dir := t.TempDir()
	a, err := newApp(filepath.Join(dir, "data"), filepath.Join(dir, "dl"))
	if err != nil {
		t.Fatal(err)
	}
	a.networks = []irc.Network{{Name: "n", Host: "127.0.0.1", Port: 1, Nick: "x"}}
	a.wake("n")
	if a.irc.Client("n") == nil {
		t.Fatal("wake didn't connect")
	}
	a.q.Restore([]queue.Download{{ID: 1, Network: "n", State: queue.Cancelled}, {ID: 2, Network: "n", State: queue.Done}})
	a.sleepIfIdle("n")
	if a.irc.Client("n") == nil {
		t.Fatal("left with a paused pack")
	}
	a.q.Remove(1)
	a.sleepIfIdle("n")
	if a.irc.Client("n") != nil {
		t.Fatal("still connected with nothing to download")
	}
	a.networks[0].Disabled = true
	a.wake("n")
	if a.irc.Client("n") != nil {
		t.Fatal("woke a network the user disconnected")
	}
}
