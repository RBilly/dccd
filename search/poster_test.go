package search

import "testing"

func TestTitle(t *testing.T) {
	for _, c := range []struct {
		file, title string
		year        int
		ok          bool
	}{
		{"The.Matrix.1999.1080p.BluRay.x264-GRP.mkv", "The Matrix", 1999, true},
		{"Breaking.Bad.S05E14.720p.HDTV.x264.mkv", "Breaking Bad", 0, true},
		{"[SubsPlease] Sousou no Frieren - 12 (1080p) [ABCD1234].mkv", "Sousou no Frieren", 0, true},
		{"2001.A.Space.Odyssey.1968.REMASTERED.mkv", "2001 A Space Odyssey", 1968, true},
		{"Dune_Part_Two_(2024)_2160p.mp4", "Dune Part Two", 2024, true},
		{"Some Show 1x03.avi", "Some Show", 0, true},
		{"ubuntu-24.04-desktop-amd64.iso", "", 0, false},
		{"Linux Magazine 2024-05.pdf", "", 0, false},
	} {
		title, year, ok := Title(c.file)
		if title != c.title || year != c.year || ok != c.ok {
			t.Errorf("Title(%q) = %q, %d, %t; want %q, %d, %t", c.file, title, year, ok, c.title, c.year, c.ok)
		}
	}
}
