package search

import (
	"os"
	"testing"
)

const euSample = `<table id="table"><thead><tr><th>Network</th></tr></thead><tbody>` +
	`<tr><td>Abandoned-IRC</td><td>#zombie-warez<br/><a href="irc://irc.abandoned-irc.net/zombie-warez"><img></a> ` +
	`<a href="#" data-s="irc.Abandoned-IRC.net" data-c="#zombie-warez" data-p="Zombie-AI xdcc send #137"><img></a></td>` +
	`<td>Zombie-AI</td><td>#137</td><td>2x</td><td>2.6G</td><td>Roots.in.the.<span class="hit">Linux</span>-R&amp;D.tar</td></tr>` +
	`<tr><td>CoreIRC</td><td>#core</td><td>[Core]Bot</td><td>#5</td><td>0x</td><td>59M</td><td>a.mkv</td></tr>` +
	`</tbody></table>`

func TestParseXdccEU(t *testing.T) {
	got := parseXdccEU(euSample)
	if len(got) != 1 { // the second row has no server: it can't be downloaded, so it's skipped
		t.Fatalf("got %d results: %+v", len(got), got)
	}
	want := Result{Network: "Abandoned-IRC", Host: "irc.abandoned-irc.net", Channel: "#zombie-warez", Bot: "Zombie-AI",
		Pack: 137, Gets: 2, Size: "2.6G", Bytes: 2791728742, Name: "Roots.in.the.Linux-R&D.tar"}
	if got[0] != want {
		t.Errorf("got  %+v\nwant %+v", got[0], want)
	}
	if bytes("700M") != 700<<20 || bytes("") != 0 || bytes("12") != 12 {
		t.Error("bytes")
	}
}

// Parses a saved real page when XDCCEU_PAGE points at one (not committed).
func TestParseXdccEUPage(t *testing.T) {
	path := os.Getenv("XDCCEU_PAGE")
	if path == "" {
		t.Skip("set XDCCEU_PAGE to a saved search.php page")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	rs := parseXdccEU(string(b))
	t.Logf("%d results, first: %+v", len(rs), rs[0])
	if len(rs) < 900 {
		t.Errorf("only %d results parsed", len(rs))
	}
}
