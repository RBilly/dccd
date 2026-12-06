package queue

import (
	"bytes"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// bot serves data[from:] to the first connection, like an XDCC bot's DCC socket.
func bot(t *testing.T, data []byte, from int) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		c.Write(data[from:])
		buf := make([]byte, 4096)
		for { // drain acks until the client hangs up
			if _, err := c.Read(buf); err != nil {
				return
			}
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func newQueue(t *testing.T) (*Queue, chan string) {
	sent := make(chan string, 100)
	q := &Queue{
		Dir: t.TempDir(), MaxActive: 2, MaxAttempts: 2,
		OfferTimeout: 5 * time.Second, Stall: 5 * time.Second, RetryBase: 10 * time.Millisecond,
		Send: func(network string, lines ...string) {
			for _, l := range lines {
				sent <- network + " " + l
			}
		},
	}
	return q, sent
}

func expectSent(t *testing.T, sent chan string, want string) {
	t.Helper()
	select {
	case got := <-sent:
		if got != want {
			t.Fatalf("sent %q, want %q", got, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("nothing sent, want %q", want)
	}
}

func waitState(t *testing.T, q *Queue, id int, st State) Download {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		for _, d := range q.List() {
			if d.ID == id && d.State == st {
				return d
			}
		}
	}
	t.Fatalf("download %d never reached %s: %+v", id, st, q.List())
	return Download{}
}

const localhost = "2130706433" // 127.0.0.1 in DCC's 32-bit form

func offer(name string, port, size int) string {
	return fmt.Sprintf("\x01DCC SEND %s %s %d %d\x01", name, localhost, port, size)
}

func TestHappyPathAndUnsolicited(t *testing.T) {
	q, sent := newQueue(t)
	data := bytes.Repeat([]byte("x"), 300_000)
	d := q.Add("net", "Bot", "#chan", 5, "")
	expectSent(t, sent, "net JOIN #chan")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 5")

	q.Incoming("net", "Stranger", offer("evil.exe", bot(t, data, 0), 10)) // not requested: ignored
	q.Incoming("other", "Bot", offer("evil.exe", bot(t, data, 0), 10))    // wrong network: ignored
	if got := q.List()[0]; got.State != Requested {
		t.Fatalf("unsolicited offer changed state: %+v", got)
	}

	q.Incoming("net", "bot", offer("a.bin", bot(t, data, 0), len(data))) // nick match is case-insensitive
	got := waitState(t, q, d.ID, Done)
	if b, _ := os.ReadFile(got.Path); !bytes.Equal(b, data) || got.Received != int64(len(data)) {
		t.Fatalf("bad result %+v", got)
	}
}

func TestResume(t *testing.T) {
	q, sent := newQueue(t)
	data := bytes.Repeat([]byte("0123456789"), 10_000)
	os.WriteFile(filepath.Join(q.Dir, "a.bin.part"), data[:4321], 0o644)
	d := q.Add("net", "Bot", "", 1, "")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1")

	port := bot(t, data, 4321)
	q.Incoming("net", "Bot", offer("a.bin", port, len(data)))
	expectSent(t, sent, fmt.Sprintf("net PRIVMSG Bot :\x01DCC RESUME a.bin %d 4321\x01", port))
	waitState(t, q, d.ID, Resuming)
	q.Incoming("net", "Bot", fmt.Sprintf("\x01DCC ACCEPT a.bin %d 4321\x01", port))
	got := waitState(t, q, d.ID, Done)
	if b, _ := os.ReadFile(got.Path); !bytes.Equal(b, data) {
		t.Fatal("resumed file mismatch")
	}
}

func TestBotNotices(t *testing.T) {
	q, sent := newQueue(t)
	d := q.Add("net", "Bot", "", 7, "")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 7")
	q.Incoming("net", "Bot", `** All Slots Full, Added you to the main queue for pack 7 ("a.bin") in position 3.`)
	if got := waitState(t, q, d.ID, BotQueued); got.Note != "bot queue position 3" {
		t.Errorf("note %q", got.Note)
	}
	q.Cancel(d.ID)
	expectSent(t, sent, "net PRIVMSG Bot :XDCC REMOVE 7")
	waitState(t, q, d.ID, Cancelled)

	d = q.Add("net", "Bot", "", 99, "")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 99")
	q.Incoming("net", "Bot", "** Invalid Pack Number, Try Again")
	if got := waitState(t, q, d.ID, Failed); got.Attempts != q.MaxAttempts {
		t.Errorf("invalid pack should not retry: %+v", got)
	}
}

func TestRetryThenFail(t *testing.T) {
	q, sent := newQueue(t)
	q.OfferTimeout = 50 * time.Millisecond
	d := q.Add("net", "Bot", "", 1, "")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1") // retried after timeout
	got := waitState(t, q, d.ID, Failed)
	if got.Attempts != 2 || !strings.Contains(got.Note, "no answer") {
		t.Errorf("%+v", got)
	}
	q.Retry(d.ID)
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1")
}

func TestOnePerBot(t *testing.T) {
	q, sent := newQueue(t)
	data := []byte("hello")
	a := q.Add("net", "Bot", "", 1, "")
	q.Add("net", "Bot", "", 2, "")
	q.Add("net", "Other", "", 3, "")
	first := map[string]bool{<-sent: true, <-sent: true} // separate goroutines: any order
	if !first["net PRIVMSG Bot :XDCC SEND 1"] || !first["net PRIVMSG Other :XDCC SEND 3"] {
		t.Fatalf("first requests %v", first)
	}
	select {
	case s := <-sent:
		t.Fatalf("second pack requested from busy bot: %q", s)
	case <-time.After(100 * time.Millisecond):
	}
	q.Incoming("net", "Bot", offer("a.bin", bot(t, data, 0), len(data)))
	waitState(t, q, a.ID, Done)
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 2")
}

func TestParseRequest(t *testing.T) {
	for in, want := range map[string]string{
		"/msg Bot|01 xdcc send #12": "Bot|01 12",
		"msg bot XDCC GET 3":        "bot 3",
	} {
		b, p, err := ParseRequest(in)
		if err != nil || fmt.Sprint(b, " ", p) != want {
			t.Errorf("%q: %s %d %v", in, b, p, err)
		}
	}
	if _, _, err := ParseRequest("/msg bot xdcc list"); err == nil {
		t.Error("expected error")
	}
}

func TestRestoreAndRemove(t *testing.T) {
	q, sent := newQueue(t)
	q.Restore([]Download{
		{ID: 4, Network: "net", Bot: "Bot", Pack: 1, State: Transferring, File: "a.bin", Attempts: 2},
		{ID: 7, Network: "net", Bot: "Other", Pack: 2, State: Done, Path: "x"},
	})
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1") // interrupted transfer is requested again
	if d := q.Add("net", "Bot", "", 3, ""); d.ID != 8 {
		t.Errorf("new ID %d after restore, want 8", d.ID)
	}

	part := filepath.Join(q.Dir, "a.bin.part")
	os.WriteFile(part, []byte("partial"), 0o644)
	q.Remove(4)
	// Cancel for the removed pack, and the freed bot slot goes to the next pack; separate goroutines, any order.
	if got := map[string]bool{<-sent: true, <-sent: true}; !got["net PRIVMSG Bot :XDCC CANCEL"] || !got["net PRIVMSG Bot :XDCC SEND 3"] {
		t.Fatalf("after remove sent %v", got)
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Error(".part not deleted on remove")
	}
	q.Remove(7)
	if ids := len(q.List()); ids != 1 {
		t.Errorf("%d downloads left, want 1", ids)
	}
}

func TestOfflineNetworkWaits(t *testing.T) {
	q, sent := newQueue(t)
	var up atomic.Bool
	q.Online = func(string) bool { return up.Load() }
	d := q.Add("net", "Bot", "", 1, "")
	select {
	case s := <-sent:
		t.Fatalf("requested while offline: %q", s)
	case <-time.After(100 * time.Millisecond):
	}
	if got := q.List()[0]; got.State != Queued || got.Attempts != 0 {
		t.Fatalf("offline download should stay queued without using an attempt: %+v", got)
	}
	up.Store(true)
	q.Kick()
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1")
	waitState(t, q, d.ID, Requested)
}

func TestRetryNow(t *testing.T) {
	q, sent := newQueue(t)
	d := q.Add("net", "Bot", "", 1, "")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1")
	q.Retry(d.ID) // still waiting for an answer: ask again now, same attempt
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1")
	if got := waitState(t, q, d.ID, Requested); got.Attempts != 1 {
		t.Errorf("attempts %d, want 1", got.Attempts)
	}
}

func TestResumeIgnored(t *testing.T) {
	resumeWait = 50 * time.Millisecond
	q, sent := newQueue(t)
	data := bytes.Repeat([]byte("0123456789"), 10_000)
	os.WriteFile(filepath.Join(q.Dir, "a.bin.part"), []byte("garbage"), 0o644)
	d := q.Add("net", "Bot", "", 1, "")
	expectSent(t, sent, "net PRIVMSG Bot :XDCC SEND 1")
	q.Incoming("net", "Bot", offer("a.bin", bot(t, data, 0), len(data)))
	<-sent // the RESUME, which this bot ignores
	got := waitState(t, q, d.ID, Done)
	if b, _ := os.ReadFile(got.Path); !bytes.Equal(b, data) || !got.NoResume {
		t.Fatalf("want the whole file from the start and NoResume: %+v", got)
	}
	if next := q.Add("net", "bot", "", 2, ""); !next.NoResume {
		t.Error("later packs from the bot should know it doesn't resume")
	}
}
