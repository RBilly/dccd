package irc

import (
	"bufio"
	"io"
	"net"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lrstanley/girc"
)

// session is one accepted client connection on the fake server.
type session struct {
	t *testing.T
	c net.Conn
	r *bufio.Reader
}

func accept(t *testing.T, ln net.Listener) *session {
	t.Helper()
	ln.(*net.TCPListener).SetDeadline(time.Now().Add(10 * time.Second))
	c, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	return &session{t, c, bufio.NewReader(c)}
}

// expect reads lines until one starts with prefix.
func (s *session) expect(prefix string) {
	s.t.Helper()
	s.c.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		line, err := s.r.ReadString('\n')
		if err != nil {
			s.t.Fatalf("waiting for %q: %v", prefix, err)
		}
		if strings.HasPrefix(line, prefix) {
			return
		}
	}
}

func (s *session) welcome() {
	s.t.Helper()
	s.expect("USER ")
	io.WriteString(s.c, ":srv 001 tester :Welcome\r\n")
}

func TestManagerAutojoinReconnectStop(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	welcomes := make(chan string, 10)
	m := &Manager{OnEvent: func(network string, e girc.Event) {
		if e.Command == girc.RPL_WELCOME {
			welcomes <- network
		}
	}}
	m.Start(Network{
		Name: "test", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Nick: "tester",
		Login: LoginNickServ, NickServPass: "secret",
		Commands: []string{"msg PyClark enter #a pw", ""},
		Channels: []Channel{{Name: "#a"}, {Name: "#b", Key: "k"}},
	})
	defer m.Stop("test")

	s := accept(t, ln)
	s.welcome()
	s.expect("PRIVMSG NickServ :IDENTIFY secret")
	s.expect("PRIVMSG PyClark :enter #a pw")
	s.expect("JOIN #a")
	s.expect("JOIN #b k")
	io.WriteString(s.c, ":bot!b@h INVITE tester #B\r\n") // invite-only channel: joined once invited
	s.expect("JOIN #b k")
	io.WriteString(s.c, ":bot!b@h INVITE tester #other\r\n") // not ours: ignored
	if got := <-welcomes; got != "test" {
		t.Errorf("OnEvent network = %q", got)
	}

	s.c.Close() // server drops us: must reconnect and rejoin
	s = accept(t, ln)
	s.welcome()
	s.expect("JOIN #a")

	if !m.SetChannels("test", nil, []Channel{{Name: "#b", Key: "k"}, {Name: "#c"}}) || m.SetChannels("nope", nil, nil) {
		t.Error("SetChannels result")
	}
	s.expect("JOIN #c")
	s.expect("PART #a")
	s.c.Close() // reconnect must use the new list
	s = accept(t, ln)
	s.welcome()
	s.expect("JOIN #b k")
	s.expect("JOIN #c")

	if m.Client("test") == nil || m.Client("nope") != nil {
		t.Error("Client lookup")
	}
	m.Stop("test")
	if m.Client("test") != nil {
		t.Error("Client after Stop")
	}
	s.c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := io.Copy(io.Discard, s.r); err != nil {
		t.Errorf("connection not closed after Stop: %v", err)
	}
}

func TestAddresses(t *testing.T) {
	got := addresses(Network{Host: "a.net", Port: 6667, Servers: []string{"b.eu/6668", "c.org:7000", "d.io", " "}})
	want := []string{"a.net:6667", "b.eu:6668", "c.org:7000", "d.io:6667"}
	if !slices.Equal(got, want) {
		t.Errorf("addresses = %q, want %q", got, want)
	}
	if Line("/msg bot hi there") != "PRIVMSG bot :hi there" || Line("/join #c") != "JOIN #c" {
		t.Error("Line")
	}
}
