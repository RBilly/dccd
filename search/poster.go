package search

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

var (
	bracketed = regexp.MustCompile(`\[[^\]]*\]|\{[^}]*\}`)
	// Where the title ends in a release name: year, episode, quality or source tags.
	titleEnd = regexp.MustCompile(`(?i)\b(?:(19|20)\d{2}|S\d{1,2}(?:E\d{1,3})?|\d{1,2}x\d{2}|\d{3,4}p|x26[45]|h\.?26[45]|hevc|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|hdtv|dvdrip|remux|complete|multi|vostfr|proper|repack)\b| - \d{1,4}\b`)
	videoExt = map[string]bool{".mkv": true, ".mp4": true, ".avi": true, ".m4v": true, ".ts": true, ".wmv": true, ".mov": true, ".webm": true, ".mpg": true}
)

// Title guesses the show or movie a video file name is about:
// "The.Matrix.1999.1080p.BluRay.x264-GRP.mkv" -> "The Matrix", 1999.
// ok is false for files that aren't videos.
func Title(file string) (title string, year int, ok bool) {
	ext := strings.ToLower(path.Ext(file))
	if !videoExt[ext] {
		return "", 0, false
	}
	s := bracketed.ReplaceAllString(strings.TrimSuffix(file, path.Ext(file)), " ")
	s = strings.NewReplacer(".", " ", "_", " ", "(", " ", ")", " ").Replace(s)
	// A leading year is part of the title ("2001 A Space Odyssey"), so search after it.
	if m := titleEnd.FindStringSubmatchIndex(s[min(len(s), 5):]); m != nil {
		cut := m[0] + min(len(s), 5)
		if m[2] >= 0 {
			year, _ = strconv.Atoi(s[cut : cut+4])
		}
		s = s[:cut]
	}
	title = strings.Join(strings.Fields(strings.Trim(s, " -")), " ")
	return title, year, len(title) >= 2
}

// Poster finds a poster image URL for a video file name, or "" if none matches.
// ponytail: IMDb's unofficial suggestion endpoint (no key needed); switch to TMDB with an API key if it goes away.
func Poster(ctx context.Context, c *http.Client, file string) (string, error) {
	title, year, ok := Title(file)
	if !ok {
		return "", nil
	}
	q := strings.ToLower(title)
	if year > 0 {
		q += " " + strconv.Itoa(year)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", "https://v3.sg.media-imdb.com/suggestion/x/"+url.PathEscape(q)+".json", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "dccd")
	resp, err := c.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("imdb: %s", resp.Status)
	}
	var body struct {
		D []struct {
			I   struct{ ImageURL string }
			Qid string
			Y   int
		}
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return "", err
	}
	for _, d := range body.D {
		switch d.Qid {
		case "movie", "tvSeries", "tvMiniSeries", "tvMovie", "tvSpecial", "video":
		default:
			continue
		}
		if d.I.ImageURL == "" || (year > 0 && d.Y != 0 && abs(d.Y-year) > 1) {
			continue
		}
		// Ask the image CDN for a 300px-wide copy instead of the multi-megabyte original.
		return strings.Replace(d.I.ImageURL, "._V1_.", "._V1_SX300.", 1), nil
	}
	return "", nil
}

func abs(n int) int { return max(n, -n) }
