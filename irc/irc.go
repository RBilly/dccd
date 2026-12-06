// Package irc keeps one auto-reconnecting girc client per configured network.
package irc

import (
	"context"
	"log"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/lrstanley/girc"
)

type Channel struct{ Name, Key string }

type Network struct {
	Name         string
	Host         string
	Port         int
	TLS          bool
	Nick         string
	SASLUser     string // SASL PLAIN when set
	SASLPass     string
	NickServPass string    // IDENTIFY on connect when set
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
	if n.SASLUser != "" {
		cfg.SASL = &girc.SASLPlain{User: n.SASLUser, Pass: n.SASLPass}
	}
	c := girc.New(cfg)
	k := &conn{c, cancel, n.JoinFirst, n.Channels}
	c.Handlers.Add(girc.CONNECTED, func(c *girc.Client, _ girc.Event) {
		if ctx.Err() != nil { // stopped while we were still dialing/registering
			c.Close()
			return
		}
		if n.NickServPass != "" {
			c.Cmd.Message("NickServ", "IDENTIFY "+n.NickServPass)
		}
		m.mu.Lock()
		chans := slices.Concat(k.first, k.chans)
		m.mu.Unlock()
		for _, ch := range chans {
			join(c, ch)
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
		for {
			start := time.Now()
			err := c.Connect()
			if ctx.Err() != nil {
				return
			}
			if time.Since(start) > time.Minute {
				backoff = time.Second
			}
			log.Printf("irc %s: disconnected (%v), retrying in %s", n.Name, err, backoff)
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
