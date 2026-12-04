package dcc

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParseSend(t *testing.T) {
	ok := []struct {
		in, name, file, ip string
		port               int
		size               int64
	}{
		{"\x01DCC SEND file.mkv 3232235777 5000 1234\x01", "file.mkv", "file.mkv", "192.168.1.1", 5000, 1234},
		{`DCC SEND "my show - 01.mkv" 3232235777 5000 99`, "my show - 01.mkv", "my show - 01.mkv", "192.168.1.1", 5000, 99},
		{"DCC SEND a.bin 10.0.0.2 6000 0", "a.bin", "a.bin", "10.0.0.2", 6000, 0},
		{"DCC SEND a.bin 2001:db8::1 6000 5", "a.bin", "a.bin", "2001:db8::1", 6000, 5},
		{`DCC SEND ../../etc/passwd 3232235777 5000 1`, "../../etc/passwd", "passwd", "192.168.1.1", 5000, 1},
	}
	for _, c := range ok {
		o, err := ParseSend(c.in)
		if err != nil {
			t.Fatalf("%q: %v", c.in, err)
		}
		if o.Name != c.name || o.Filename != c.file || o.IP.String() != c.ip || o.Port != c.port || o.Size != c.size {
			t.Errorf("%q: got %+v", c.in, o)
		}
	}
	bad := []string{
		"DCC CHAT chat 3232235777 5000",
		"DCC SEND a.bin 3232235777 5000",      // missing size
		"DCC SEND a.bin 3232235777 0 100 tok", // passive: ip field becomes "0"
		"DCC SEND a.bin 3232235777 0 100",     // port 0
		"DCC SEND a.bin 3232235777 5000 -1",   // negative size
		"DCC SEND .. 3232235777 5000 1",       // empty after sanitizing
		"DCC SEND a.bin 3232235777 99999 1",   // port overflow
	}
	for _, in := range bad {
		if _, err := ParseSend(in); err == nil {
			t.Errorf("%q: expected error", in)
		}
	}
}

func TestSafeName(t *testing.T) {
	for in, want := range map[string]string{
		`C:\x\evil.exe`:  "evil.exe",
		"a/b/../c.txt":   "c.txt",
		".hidden":        "hidden",
		"we<ird>|?.txt":  "we_ird___.txt",
		"tab\there.txt":  "tab_here.txt",
		"  spaced.mkv  ": "spaced.mkv",
	} {
		if got, err := SafeName(in); err != nil || got != want {
			t.Errorf("SafeName(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"", ".", "..", strings.Repeat("a", 241)} {
		if _, err := SafeName(in); err == nil {
			t.Errorf("SafeName(%q): expected error", in)
		}
	}
}

func TestResumeAccept(t *testing.T) {
	o := Offer{Name: "my file.mkv", Port: 5000}
	if got := ResumeMsg(o, 42); got != "\x01DCC RESUME \"my file.mkv\" 5000 42\x01" {
		t.Errorf("ResumeMsg = %q", got)
	}
	port, pos, err := ParseAccept("\x01DCC ACCEPT \"my file.mkv\" 5000 42\x01")
	if err != nil || port != 5000 || pos != 42 {
		t.Errorf("ParseAccept = %d, %d, %v", port, pos, err)
	}
}

// sender serves data[from:] once and reports the last ack it read.
func sender(t *testing.T, data []byte, from int64, stall bool) (Offer, chan uint32) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	acks := make(chan uint32, 1)
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		if stall {
			time.Sleep(time.Second)
			return
		}
		go c.Write(data[from:])
		var last uint32
		b := make([]byte, 4)
		for last != uint32(len(data)) {
			if _, err := io.ReadFull(c, b); err != nil {
				break
			}
			last = binary.BigEndian.Uint32(b)
		}
		acks <- last
	}()
	return Offer{Name: "f.bin", Filename: "f.bin", IP: net.IPv4(127, 0, 0, 1),
		Port: ln.Addr().(*net.TCPAddr).Port, Size: int64(len(data))}, acks
}

func TestDownload(t *testing.T) {
	data := bytes.Repeat([]byte("0123456789"), 50_000) // 500 KB, many reads
	dir := t.TempDir()

	o, acks := sender(t, data, 0, false)
	var last int64
	got, err := Download(context.Background(), o, dir, 0, 5*time.Second, func(n int64) { last = n })
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(got); !bytes.Equal(b, data) || last != int64(len(data)) {
		t.Fatalf("content mismatch, progress %d", last)
	}
	if a := <-acks; a != uint32(len(data)) {
		t.Errorf("final ack %d", a)
	}

	// Second download of the same name must not overwrite the first.
	o, _ = sender(t, data, 0, false)
	if got2, err := Download(context.Background(), o, dir, 0, 5*time.Second, nil); err != nil || filepath.Base(got2) != "f (1).bin" {
		t.Errorf("second download: %q, %v", got2, err)
	}
}

func TestDownloadResume(t *testing.T) {
	data := bytes.Repeat([]byte("abcdefgh"), 10_000)
	dir := t.TempDir()
	const have = 12_345
	o, acks := sender(t, data, have, false)
	os.WriteFile(filepath.Join(dir, "f.bin.part"), data[:have], 0o644)
	if PartSize(dir, o) != have {
		t.Fatal("PartSize")
	}
	got, err := Download(context.Background(), o, dir, have, 5*time.Second, nil)
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(got); !bytes.Equal(b, data) {
		t.Fatal("resumed content mismatch")
	}
	if a := <-acks; a != uint32(len(data)) {
		t.Errorf("final ack %d, acks must count the resume offset", a)
	}
	// Wrong offset is refused instead of corrupting the file.
	os.WriteFile(filepath.Join(dir, "f.bin.part"), data[:10], 0o644)
	if _, err := Download(context.Background(), o, dir, 20, time.Second, nil); err == nil {
		t.Error("expected offset mismatch error")
	}
}

func TestDownloadFailures(t *testing.T) {
	data := []byte("hello world")

	o, _ := sender(t, data, 0, true)
	if _, err := Download(context.Background(), o, t.TempDir(), 0, 100*time.Millisecond, nil); err == nil {
		t.Error("stall: expected error")
	}

	o, _ = sender(t, data, 0, false)
	o.Size = 5
	if _, err := Download(context.Background(), o, t.TempDir(), 0, time.Second, nil); err == nil {
		t.Error("oversize: expected error")
	}

	o, _ = sender(t, data, 0, true)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := Download(ctx, o, t.TempDir(), 0, 5*time.Second, nil); err != context.DeadlineExceeded {
		t.Errorf("cancel: got %v", err)
	}
}
