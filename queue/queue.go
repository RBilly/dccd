// Package queue schedules XDCC requests and drives them through DCC transfers.
package queue

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"dccd/dcc"
)

type State string

const (
	Queued       State = "queued"
	Requested    State = "requested"    // "xdcc send" sent, waiting for an offer
	BotQueued    State = "bot_queued"   // bot put us in its queue
	Resuming     State = "resuming"     // DCC RESUME sent, waiting for ACCEPT
	Transferring State = "transferring" //
	RetryWait    State = "retry_wait"
	Done         State = "done"
	Failed       State = "failed"
	Cancelled    State = "cancelled"
	Removed      State = "removed" // only ever seen by OnChange
)

type Download struct {
	ID                    int
	Network, Bot, Channel string
	Pack                  int
	State                 State
	File                  string
	Size, Received        int64
	Attempts              int
	Note                  string // last bot notice or error
	Path                  string // final file once Done
	Poster                string // image URL, set by SetPoster
	NoResume              bool   // the bot ignored a DCC RESUME: pausing it means starting over
	Speed                 int64  // average bytes/s of the transfer that finished it
	Created, Finished     time.Time

	offer  dcc.Offer
	timer  *time.Timer
	cancel context.CancelFunc
	pushed time.Time // last progress OnChange
}

func (d *Download) active() bool {
	switch d.State {
	case Requested, BotQueued, Resuming, Transferring:
		return true
	}
	return false
}

type Queue struct {
	Dir          string
	MaxActive    int           // parallel requests/transfers; bot-queued ones don't count
	MaxAttempts  int           //
	OfferTimeout time.Duration // requested/resuming with no answer counts as a failed attempt
	Stall        time.Duration // transfer with no data for this long fails
	RetryBase    time.Duration // backoff: RetryBase * 2^(attempt-1), max 32x

	// Send writes raw IRC lines, in order, on a network. Called on its own goroutine.
	Send func(network string, lines ...string)
	// OnChange receives a copy after every state change and at most once a
	// second during a transfer. Called with the queue locked: don't call back in.
	OnChange func(Download)
	// Online reports whether requests can be sent on a network; nil means always.
	// Downloads for offline networks stay queued. Call Kick when one comes online.
	Online func(network string) bool

	mu     sync.Mutex
	nextID int
	dls    []*Download
}

// Kick starts whatever can start now, e.g. after a network (re)connects.
func (q *Queue) Kick() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.schedule()
}

// Update changes the queue's limits and timeouts while it runs.
func (q *Queue) Update(f func(q *Queue)) {
	q.mu.Lock()
	defer q.mu.Unlock()
	f(q)
	q.schedule()
}

// Add queues pack #n from bot. channel, if set, is joined before requesting.
// file is the expected file name if known (e.g. from a search); the bot's offer replaces it.
func (q *Queue) Add(network, bot, channel string, pack int, file string) Download {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.nextID++
	d := &Download{ID: q.nextID, Network: network, Bot: bot, Channel: channel, Pack: pack, File: file, State: Queued, Created: time.Now()}
	d.NoResume = slices.ContainsFunc(q.dls, func(x *Download) bool { return x.NoResume && x.Network == network && strings.EqualFold(x.Bot, bot) })
	q.dls = append(q.dls, d)
	q.changed(d)
	q.schedule()
	return *d
}

var reqRe = regexp.MustCompile(`(?i)^\s*/?msg\s+(\S+)\s+xdcc\s+(?:send|get)\s+#?(\d+)\s*$`)

// ParseRequest parses the "/msg Bot xdcc send #12" lines XDCC listing sites hand out.
func ParseRequest(line string) (bot string, pack int, err error) {
	m := reqRe.FindStringSubmatch(line)
	if m == nil {
		return "", 0, fmt.Errorf("not an xdcc request: %q", line)
	}
	pack, err = strconv.Atoi(m[2])
	return m[1], pack, err
}

func (q *Queue) List() []Download {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := make([]Download, len(q.dls))
	for i, d := range q.dls {
		out[i] = *d
	}
	return out
}

// Restore loads downloads saved from a previous run. Anything that was in
// flight is requeued and will resume from its .part file.
func (q *Queue) Restore(ds []Download) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, d := range ds {
		if d.active() || d.State == RetryWait {
			d.State, d.Attempts = Queued, 0
		}
		q.nextID = max(q.nextID, d.ID)
		q.dls = append(q.dls, &d)
	}
	q.schedule()
}

// Remove forgets a download, cancelling it first. Unfinished ones also lose
// their .part file; finished files are left alone.
func (q *Queue) Remove(id int) {
	q.mu.Lock()
	defer q.mu.Unlock()
	d := q.find(id)
	if d == nil {
		return
	}
	q.cancel(d)
	if d.State != Done && d.File != "" {
		// ponytail: on Windows this can lose the race with the closing transfer; the .part then stays.
		os.Remove(dcc.PartPath(q.Dir, dcc.Offer{Filename: d.File}))
	}
	q.dls = slices.DeleteFunc(q.dls, func(x *Download) bool { return x == d })
	d.State = Removed
	q.changed(d)
}

// Cancel stops a download, asking the bot to drop us if it already knows us.
func (q *Queue) Cancel(id int) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if d := q.find(id); d != nil {
		q.cancel(d)
	}
}

func (q *Queue) cancel(d *Download) {
	if d.State == Done || d.State == Failed || d.State == Cancelled {
		return
	}
	switch d.State {
	case BotQueued:
		go q.Send(d.Network, fmt.Sprintf("PRIVMSG %s :XDCC REMOVE %d", d.Bot, d.Pack))
	case Requested, Resuming:
		go q.Send(d.Network, fmt.Sprintf("PRIVMSG %s :XDCC CANCEL", d.Bot))
	}
	q.set(d, Cancelled, "")
	q.schedule()
}

// SetPoster attaches a poster image URL to a download.
func (q *Queue) SetPoster(id int, url string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if d := q.find(id); d != nil {
		d.Poster = url
		q.changed(d)
	}
}

// Retry requeues a failed or cancelled (paused) download with a fresh attempt
// budget, or asks again right away instead of waiting out a retry or an
// unanswered request.
func (q *Queue) Retry(id int) {
	q.mu.Lock()
	defer q.mu.Unlock()
	switch d := q.find(id); {
	case d == nil:
	case d.State == Failed || d.State == Cancelled:
		d.Attempts = 0
		q.set(d, Queued, "")
		q.schedule()
	case d.State == RetryWait || d.State == Requested:
		if d.State == Requested {
			d.Attempts-- // the unanswered request doesn't count
		}
		q.set(d, Queued, "")
		q.schedule()
	}
}

var (
	queuedRe  = regexp.MustCompile(`(?i)queue.*?position\D{0,5}(\d+)`)
	invalidRe = regexp.MustCompile(`(?i)invalid pack`)
)

// Incoming feeds a PRIVMSG/NOTICE (CTCP included, \x01 delimiters intact) from nick on network.
func (q *Queue) Incoming(network, nick, text string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	d := q.waiting(network, nick)
	if d == nil {
		if strings.HasPrefix(strings.ToUpper(strings.Trim(text, "\x01")), "DCC SEND") {
			// ponytail: unsolicited offers are dropped; add an approval list with the web UI.
			log.Printf("queue: ignoring unsolicited DCC offer from %s on %s", nick, network)
		}
		return
	}
	switch t := strings.Trim(text, "\x01"); {
	case strings.HasPrefix(strings.ToUpper(t), "DCC SEND"):
		if d.State != Requested && d.State != BotQueued {
			return
		}
		o, err := dcc.ParseSend(t)
		if err != nil {
			q.fail(d, err)
			return
		}
		d.offer, d.File, d.Size = o, o.Filename, o.Size
		pos := dcc.PartSize(q.Dir, o)
		if d.NoResume && pos > 0 {
			os.Remove(dcc.PartPath(q.Dir, o)) // asking would only waste resumeWait
			pos = 0
		}
		if pos > 0 && (o.Size == 0 || pos >= o.Size) {
			os.Remove(dcc.PartPath(q.Dir, o)) // can't resume: start over
			pos = 0
		}
		if pos == 0 {
			q.transfer(d, 0)
			return
		}
		go q.Send(network, fmt.Sprintf("PRIVMSG %s :%s", nick, dcc.ResumeMsg(o, pos)))
		d.Received = pos
		q.set(d, Resuming, "")
		q.resumeTimeout(d)
	case strings.HasPrefix(strings.ToUpper(t), "DCC ACCEPT"):
		port, pos, err := dcc.ParseAccept(t)
		if d.State != Resuming || err != nil || port != d.offer.Port {
			return
		}
		q.transfer(d, pos)
	case d.State == Requested || d.State == BotQueued:
		if m := queuedRe.FindStringSubmatch(t); m != nil {
			q.set(d, BotQueued, "bot queue position "+m[1])
		} else if invalidRe.MatchString(t) {
			d.Attempts = q.MaxAttempts // retrying won't make the pack exist
			q.fail(d, errors.New(t))
		} else {
			d.Note = t
			q.changed(d)
		}
	}
}

// waiting finds the download expecting something from nick.
func (q *Queue) waiting(network, nick string) *Download {
	for _, d := range q.dls {
		if d.Network == network && strings.EqualFold(d.Bot, nick) && d.State != Transferring && d.active() {
			return d
		}
	}
	return nil
}

func (q *Queue) find(id int) *Download {
	for _, d := range q.dls {
		if d.ID == id {
			return d
		}
	}
	return nil
}

// schedule starts queued downloads while slots are free, one per bot.
func (q *Queue) schedule() {
	running, busy := 0, map[string]bool{}
	for _, d := range q.dls {
		if d.active() {
			busy[d.Network+"\x00"+strings.ToLower(d.Bot)] = true
			if d.State != BotQueued {
				running++
			}
		}
	}
	for _, d := range q.dls {
		key := d.Network + "\x00" + strings.ToLower(d.Bot)
		if d.State != Queued || busy[key] || running >= q.MaxActive || (q.Online != nil && !q.Online(d.Network)) {
			continue
		}
		busy[key] = true
		running++
		d.Attempts++
		var lines []string
		if d.Channel != "" {
			lines = append(lines, "JOIN "+d.Channel) // bots often require it; harmless if already in
		}
		go q.Send(d.Network, append(lines, fmt.Sprintf("PRIVMSG %s :XDCC SEND %d", d.Bot, d.Pack))...)
		q.set(d, Requested, "")
		q.timeout(d)
	}
}

// resumeWait is how long a bot gets to accept a DCC RESUME. Many bots never
// answer one; their offer still stands, so the file is then fetched from the start.
var resumeWait = 15 * time.Second

func (q *Queue) resumeTimeout(d *Download) {
	d.timer = time.AfterFunc(resumeWait, func() {
		q.mu.Lock()
		defer q.mu.Unlock()
		if d.State != Resuming {
			return
		}
		log.Printf("queue: %s on %s doesn't resume; downloading %s from the start", d.Bot, d.Network, d.File)
		for _, x := range q.dls { // every pack from this bot: the UI stops offering Pause for them
			if x.Network == d.Network && strings.EqualFold(x.Bot, d.Bot) && !x.NoResume {
				x.NoResume = true
				if x != d {
					q.changed(x)
				}
			}
		}
		os.Remove(dcc.PartPath(q.Dir, d.offer))
		q.transfer(d, 0)
	})
}

// timeout fails the current attempt if d is still in its state after OfferTimeout.
func (q *Queue) timeout(d *Download) {
	st := d.State
	d.timer = time.AfterFunc(q.OfferTimeout, func() {
		q.mu.Lock()
		defer q.mu.Unlock()
		if d.State == st {
			q.fail(d, fmt.Errorf("no answer from %s", d.Bot))
		}
	})
}

func (q *Queue) transfer(d *Download, offset int64) {
	ctx, cancel := context.WithCancel(context.Background())
	d.cancel = cancel
	d.Received = offset
	q.set(d, Transferring, "")
	stall := q.Stall // read under the lock; Update may change it
	start := time.Now()
	go func() {
		path, err := dcc.Download(ctx, d.offer, q.Dir, offset, stall, func(n int64) {
			q.mu.Lock()
			defer q.mu.Unlock()
			d.Received = n
			if time.Since(d.pushed) >= time.Second {
				q.changed(d)
			}
		})
		q.mu.Lock()
		defer q.mu.Unlock()
		if ctx.Err() != nil { // cancelled by set(): d may already be on a newer attempt
			return
		}
		cancel()
		if err != nil {
			q.fail(d, err)
			return
		}
		d.Path, d.Finished = path, time.Now()
		if secs := d.Finished.Sub(start).Seconds(); secs > 0 {
			d.Speed = int64(float64(d.Received-offset) / secs)
		}
		q.set(d, Done, "")
		q.schedule()
	}()
}

// fail ends the current attempt: retry later, or give up after MaxAttempts.
func (q *Queue) fail(d *Download, err error) {
	if d.Attempts >= q.MaxAttempts {
		q.set(d, Failed, err.Error())
		q.schedule()
		return
	}
	q.set(d, RetryWait, err.Error())
	wait := q.RetryBase << min(d.Attempts-1, 5)
	d.timer = time.AfterFunc(wait, func() {
		q.mu.Lock()
		defer q.mu.Unlock()
		if d.State == RetryWait {
			q.set(d, Queued, d.Note)
			q.schedule()
		}
	})
	q.schedule()
}

// set moves d to st, cancelling whatever the previous state had pending.
func (q *Queue) set(d *Download, st State, note string) {
	if d.timer != nil {
		d.timer.Stop()
		d.timer = nil
	}
	if d.cancel != nil && st != Transferring {
		d.cancel()
		d.cancel = nil
	}
	d.State, d.Note = st, note
	q.changed(d)
}

func (q *Queue) changed(d *Download) {
	d.pushed = time.Now()
	if q.OnChange != nil {
		q.OnChange(*d)
	}
}
