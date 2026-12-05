// Package search finds XDCC packs on public indexers.
package search

import (
	"context"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Result is one pack offered by a bot.
type Result struct {
	Network string // indexer's name for it, e.g. "Abandoned-IRC"
	Host    string // IRC server, e.g. "irc.abandoned-irc.net"
	Channel string // where the bot sits
	Bot     string
	Pack    int
	Gets    int    // times downloaded
	Size    string // as listed, e.g. "1.4G"
	Bytes   int64  // Size, approximately
	Name    string
}

// XdccEU searches www.xdcc.eu, which returns at most 1000 results.
func XdccEU(ctx context.Context, c *http.Client, query string) ([]Result, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", "https://www.xdcc.eu/search.php?searchkey="+url.QueryEscape(query), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "dccd")
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("xdcc.eu answered %s", resp.Status)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	return parseXdccEU(string(b)), nil
}

var (
	// Network | Channel (+ links carrying the server) | Bot | #pack | gets | size | name
	euRow  = regexp.MustCompile(`(?s)<tr><td>(.*?)</td><td>(.*?)</td><td>(.*?)</td><td>#(\d+)</td><td>(\d*)x?</td><td>(.*?)</td><td>(.*?)</td></tr>`)
	euAttr = regexp.MustCompile(`data-([sc])="([^"]*)"`)
	tags   = regexp.MustCompile(`<[^>]*>`)
)

func parseXdccEU(page string) []Result {
	var out []Result
	for _, m := range euRow.FindAllStringSubmatch(page, -1) {
		r := Result{Network: text(m[1]), Bot: text(m[3]), Size: text(m[6]), Name: text(m[7])}
		for _, a := range euAttr.FindAllStringSubmatch(m[2], -1) {
			if a[1] == "s" {
				r.Host = strings.ToLower(html.UnescapeString(a[2]))
			} else {
				r.Channel = html.UnescapeString(a[2])
			}
		}
		r.Pack, _ = strconv.Atoi(m[4])
		r.Gets, _ = strconv.Atoi(m[5])
		r.Bytes = bytes(r.Size)
		if r.Bot != "" && r.Host != "" && r.Pack > 0 {
			out = append(out, r)
		}
	}
	return out
}

func text(s string) string {
	return strings.TrimSpace(html.UnescapeString(tags.ReplaceAllString(s, "")))
}

// bytes reads sizes like "700M" or "1.4G".
func bytes(s string) int64 {
	if s == "" {
		return 0
	}
	mult := map[byte]float64{'K': 1 << 10, 'M': 1 << 20, 'G': 1 << 30, 'T': 1 << 40}[s[len(s)-1]]
	if mult == 0 {
		mult, s = 1, s+"B"
	}
	f, err := strconv.ParseFloat(s[:len(s)-1], 64)
	if err != nil {
		return 0
	}
	return int64(f * mult)
}
