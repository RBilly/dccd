// Package irc keeps one auto-reconnecting girc client per configured network.
package irc

import (
	"context"
	"crypto/tls"
	"log"
	"net"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/lrstanley/girc"
)

type Channel struct{ Name, Key string }

// Login methods.
const (
	LoginSASL        = "sasl"         // SASL PLAIN while connecting
	LoginPass        = "pass"         // server password (PASS)
	LoginNickServ    = "nickserv"     // /msg NickServ IDENTIFY
	LoginNickServCmd = "nickserv-cmd" // /NICKSERV IDENTIFY
)

// Line turns console input into a raw IRC line: "/msg bot hi" -> "PRIVMSG bot :hi",
// "/join #c" -> "JOIN #c"; anything without a leading slash is sent raw.
func Line(s string) string {
	s = strings.TrimSpace(strings.NewReplacer("\r", "", "\n", "").Replace(s))
	if !strings.HasPrefix(s, "/") {
		return s
	}
	cmd, rest, _ := strings.Cut(s[1:], " ")
	if strings.EqualFold(cmd, "msg") {
		target, text, _ := strings.Cut(rest, " ")
		return "PRIVMSG " + target + " :" + text
	}
	return strings.TrimSpace(strings.ToUpper(cmd) + " " + rest)
}

// addresses lists where n can be reached: its server first, then Servers
// ("host:port" or HexChat's "host/port"; no port means n.Port).
func addresses(n Network) []string {
	out := []string{net.JoinHostPort(n.Host, strconv.Itoa(n.Port))}
	for _, s := range n.Servers {
		s = strings.TrimSpace(strings.Replace(s, "/", ":", 1))
		if s == "" {
			continue
		}
		if _, _, err := net.SplitHostPort(s); err != nil {
			s = net.JoinHostPort(s, strconv.Itoa(n.Port))
		}
		out = append(out, s)
	}
	return out
}

type Network struct {
	Name         string
	Host         string
	Port         int
	TLS          bool
	TLSInsecure  bool     // accept any certificate (self-signed, expired, wrong name)
	Servers      []string // other addresses ("host:port"), tried in turn when one fails
	Nick         string
	Login        string // "" none, LoginSASL, LoginPass, LoginNickServ or LoginNickServCmd
	SASLUser     string // LoginSASL: SASL PLAIN
	SASLPass     string
	ServerPass   string    // LoginPass: PASS
	NickServPass string    // LoginNickServ / LoginNickServCmd: IDENTIFY on connect
	Commands     []string  // sent on every connect after logging in, before joining: "msg bot invite me"
	JoinFirst    []Channel // required by the network before any bot sends; joined first, requests wait for them
	Channels     []Channel // where bots listen; joined after JoinFirst
	Disabled     bool      // ignored by Manager; callers don't Start disabled networks
}

// Manager is ready to use as a zero value. OnEvent, if set, sees every event
// from every network; it must be set before the first Start.
type Manager struct {
	OnEvent func(network string, e girc.Event)

	mu    sync.Mutex
	conns map[string]*conn
}

type conn struct {
	c      *girc.Client
	cancel context.CancelFunc
	first  []Channel // Network.JoinFirst; guarded by Manager.mu
	chans  []Channel // Network.Channels; both rejoined on every connect
}

// Start connects n (replacing any running connection of the same name) and
// keeps it connected, rejoining its channels after every reconnect.
func (m *Manager) Start(n Network) {
	m.Stop(n.Name)
	ctx, cancel := context.WithCancel(context.Background())

	cfg := girc.Config{Server: n.Host, Port: n.Port, SSL: n.TLS, Nick: n.Nick, User: n.Nick, Name: n.Nick, Version: "dccd"}
	switch n.Login {
	case LoginSASL:
		cfg.SASL = &girc.SASLPlain{User: n.SASLUser, Pass: n.SASLPass}
	case LoginPass:
		cfg.ServerPass = n.ServerPass
	}
	if n.TLS && n.TLSInsecure {
		cfg.TLSConfig = &tls.Config{InsecureSkipVerify: true}
	}
	c := girc.New(cfg)
	k := &conn{c, cancel, n.JoinFirst, n.Channels}
	c.Handlers.Add(girc.CONNECTED, func(c *girc.Client, _ girc.Event) {
		if ctx.Err() != nil { // stopped while we were still dialing/registering
			c.Close()
			return
		}
		switch {
		case n.Login == LoginNickServ && n.NickServPass != "":
			c.Cmd.Message("NickServ", "IDENTIFY "+n.NickServPass)
		case n.Login == LoginNickServCmd && n.NickServPass != "":
			c.Cmd.SendRaw("NICKSERV IDENTIFY " + n.NickServPass)
		}
		for _, cmd := range n.Commands { // HexChat style: the slash is optional
			if cmd = strings.TrimSpace(cmd); cmd != "" {
				c.Cmd.SendRaw(Line("/" + strings.TrimPrefix(cmd, "/")))
			}
		}
		m.mu.Lock()
		chans := slices.Concat(k.first, k.chans)
		m.mu.Unlock()
		for _, ch := range chans {
			join(c, ch)
		}
	})
	// Invite-only channels: a connect command often asks a bot for the invite,
	// which arrives after our first JOIN failed. Join once invited.
	c.Handlers.Add(girc.INVITE, func(c *girc.Client, e girc.Event) {
		if len(e.Params) < 2 {
			return
		}
		m.mu.Lock()
		chans := slices.Concat(k.first, k.chans)
		m.mu.Unlock()
		for _, ch := range chans {
			if strings.EqualFold(ch.Name, e.Params[1]) && !c.IsInChannel(ch.Name) {
				join(c, ch)
			}
		}
	})
	if m.OnEvent != nil {
		c.Handlers.Add(girc.ALL_EVENTS, func(_ *girc.Client, e girc.Event) { m.OnEvent(n.Name, e) })
	}

	m.mu.Lock()
	if m.conns == nil {
		m.conns = map[string]*conn{}
	}
	m.conns[n.Name] = k
	m.mu.Unlock()

	go func() {
		defer context.AfterFunc(ctx, c.Close)()
		backoff := time.Second
		addrs := addresses(n)
		for try := 0; ; try++ {
			host, port, _ := net.SplitHostPort(addrs[try%len(addrs)]) // next server after each failure
			c.Config.Server = host
			c.Config.Port, _ = strconv.Atoi(port)
			start := time.Now()
			err := c.Connect()
			if ctx.Err() != nil {
				return
			}
			if time.Since(start) > time.Minute {
				backoff = time.Second
			}
			log.Printf("irc %s: disconnected from %s (%v), retrying in %s", n.Name, addrs[try%len(addrs)], err, backoff)
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			backoff = min(backoff*2, 5*time.Minute)
		}
	}()
}

// Stop disconnects the network and stops reconnecting. Unknown names are a no-op.
func (m *Manager) Stop(name string) {
	m.mu.Lock()
	k := m.conns[name]
	delete(m.conns, name)
	m.mu.Unlock()
	if k != nil {
		k.cancel()
	}
}

// Client returns the live client for sending (Cmd.Message, Cmd.JoinKey, ...)
// and inspecting state (IsConnected, GetNick), or nil if the network isn't started.
func (m *Manager) Client(name string) *girc.Client {
	m.mu.Lock()
	defer m.mu.Unlock()
	if k := m.conns[name]; k != nil {
		return k.c
	}
	return nil
}

// SetChannels changes a running network's channel lists without reconnecting:
// new channels are joined now, dropped ones parted. Returns false if the
// network isn't started.
func (m *Manager) SetChannels(name string, first, bots []Channel) bool {
	chans := slices.Concat(first, bots)
	m.mu.Lock()
	k := m.conns[name]
	var old []Channel
	if k != nil {
		old = slices.Concat(k.first, k.chans)
		k.first, k.chans = first, bots
	}
	m.mu.Unlock()
	if k == nil {
		return false
	}
	if k.c.IsConnected() {
		has := func(l []Channel, c Channel) bool {
			return slices.ContainsFunc(l, func(x Channel) bool { return strings.EqualFold(x.Name, c.Name) })
		}
		for _, c := range chans {
			if !has(old, c) {
				join(k.c, c)
			}
		}
		for _, c := range old {
			if !has(chans, c) {
				k.c.Cmd.Part(c.Name)
			}
		}
	}
	return true
}

func join(c *girc.Client, ch Channel) {
	if ch.Key != "" {
		c.Cmd.JoinKey(ch.Name, ch.Key)
	} else {
		c.Cmd.Join(ch.Name)
	}
}

// Ready reports whether requests can go out on the network: connected and in
// every configured channel (JoinFirst: some networks only let you download
// from bots once you're in a given channel), or connected for longer than
// grace, in case a channel never lets us in.
func (m *Manager) Ready(name string, grace time.Duration) bool {
	m.mu.Lock()
	k := m.conns[name]
	m.mu.Unlock()
	if k == nil || !k.c.IsConnected() {
		return false
	}
	if since, err := k.c.ConnSince(); err == nil && *since > grace {
		return true
	}
	m.mu.Lock()
	chans := slices.Concat(k.first, k.chans) // bot channels too: a request joining one itself would race the join on connect
	m.mu.Unlock()
	for _, ch := range chans {
		if !k.c.IsInChannel(ch.Name) {
			return false
		}
	}
	return true
}
