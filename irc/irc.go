// Package irc keeps one auto-reconnecting girc client per configured network.
package irc

import (
	"context"
	"log"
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
	NickServPass string // IDENTIFY on connect when set
	Channels     []Channel
	Disabled     bool // ignored by Manager; callers don't Start disabled networks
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
}

// Start connects n (replacing any running connection of the same name) and
// keeps it connected, rejoining n.Channels after every reconnect.
func (m *Manager) Start(n Network) {
	m.Stop(n.Name)
	ctx, cancel := context.WithCancel(context.Background())

	cfg := girc.Config{Server: n.Host, Port: n.Port, SSL: n.TLS, Nick: n.Nick, User: n.Nick, Name: n.Nick, Version: "dccd"}
	if n.SASLUser != "" {
		cfg.SASL = &girc.SASLPlain{User: n.SASLUser, Pass: n.SASLPass}
	}
	c := girc.New(cfg)
	c.Handlers.Add(girc.CONNECTED, func(c *girc.Client, _ girc.Event) {
		if ctx.Err() != nil { // stopped while we were still dialing/registering
			c.Close()
			return
		}
		if n.NickServPass != "" {
			c.Cmd.Message("NickServ", "IDENTIFY "+n.NickServPass)
		}
		for _, ch := range n.Channels {
			if ch.Key != "" {
				c.Cmd.JoinKey(ch.Name, ch.Key)
			} else {
				c.Cmd.Join(ch.Name)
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
	m.conns[n.Name] = &conn{c, cancel}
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
