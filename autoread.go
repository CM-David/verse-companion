package main

import (
	"context"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	pb "versecompanion/internal/telemetrypb"
)

// Auto-read (optional, off until the player switches it on).
//
// The game's telemetry does not carry what a mining scan shows, so with this
// on the helper reads those numbers off the game's own picture: it takes a
// picture of the game window, hands it to the text reader built into Windows,
// and keeps only the scan numbers it finds. It looks only while the game
// reports a mining or scanning seat mode and the game window is in front.
// The picture is never written to disk and never leaves the PC.

// ScanReading is what was read from one scan panel.
type ScanReading struct {
	Seq  uint64   `json:"seq"`
	At   int64    `json:"at"`
	Sigs []int    `json:"sigs,omitempty"` // numbers shown next to "RS", likeliest first
	Mass float64  `json:"mass,omitempty"`
	Res  *float64 `json:"res,omitempty"`
	Inst *float64 `json:"inst,omitempty"`
}

// same reports whether two readings show the same numbers.
func (r ScanReading) same(o ScanReading) bool {
	eq := func(a, b *float64) bool { return (a == nil) == (b == nil) && (a == nil || *a == *b) }
	if r.Mass != o.Mass || !eq(r.Res, o.Res) || !eq(r.Inst, o.Inst) || len(r.Sigs) != len(o.Sigs) {
		return false
	}
	for i := range r.Sigs {
		if r.Sigs[i] != o.Sigs[i] {
			return false
		}
	}
	return true
}

func (r ScanReading) empty() bool { return r.Mass == 0 && len(r.Sigs) == 0 }

var (
	// A signature is a whole number, on the same line as its "RS".
	reScanSigA = regexp.MustCompile(`(?i)(?:^|[^0-9.,])([0-9][0-9, ]{2,9}[0-9]) {0,2}RS\b`)
	reScanSigB = regexp.MustCompile(`(?i)\bRS\b[ :]{1,3}([0-9][0-9,]{2,9}[0-9])(?:[^0-9.,]|$)`)
	// The scanner's own tag is a number with a thousands comma and no letters
	// ("21,350"); nothing else on the screen is written that way.
	reScanSigC = regexp.MustCompile(`(?:^|[ \t])([0-9]{1,3},[0-9]{3})(?:[ \t]|$)`)
)

// scanNumber turns "12,345.6" into 12345.6. A comma is a thousands mark,
// unless it is the only mark and is not followed by exactly three digits.
func scanNumber(s string) (float64, bool) {
	s = strings.TrimRight(strings.ReplaceAll(strings.TrimSpace(s), " ", ""), ".,")
	if s == "" {
		return 0, false
	}
	if !strings.Contains(s, ".") && strings.Count(s, ",") == 1 {
		if i := strings.Index(s, ","); len(s)-i-1 != 3 {
			s = strings.Replace(s, ",", ".", 1)
		}
	}
	s = strings.ReplaceAll(s, ",", "")
	if strings.Count(s, ".") > 1 {
		return 0, false
	}
	v, err := strconv.ParseFloat(s, 64)
	return v, err == nil
}

// ocrWord is one word found in a picture, with its box there.
type ocrWord struct {
	T          string
	X, Y, W, H float64
}

// rowsText puts words back into lines by where they are: words at the same
// height make one line, left to right, however far apart they stand.
func rowsText(words []ocrWord) string {
	ws := append([]ocrWord(nil), words...)
	sort.SliceStable(ws, func(i, j int) bool { return ws[i].Y+ws[i].H/2 < ws[j].Y+ws[j].H/2 })
	var rows [][]ocrWord
	for _, w := range ws {
		if w.H <= 0 || strings.TrimSpace(w.T) == "" {
			continue
		}
		mid := w.Y + w.H/2
		placed := false
		// Only the newest few rows can still be at this height.
		for i := len(rows) - 1; i >= 0 && i >= len(rows)-4; i-- {
			f := rows[i][0]
			fm := f.Y + f.H/2
			if math.Abs(mid-fm) < 0.5*math.Min(w.H, f.H) && math.Max(w.H, f.H) < 2.2*math.Min(w.H, f.H) {
				rows[i] = append(rows[i], w)
				placed = true
				break
			}
		}
		if !placed {
			rows = append(rows, []ocrWord{w})
		}
	}
	var b strings.Builder
	for _, row := range rows {
		sort.SliceStable(row, func(i, j int) bool { return row[i].X < row[j].X })
		for i, w := range row {
			if i > 0 {
				b.WriteByte(' ')
			}
			b.WriteString(strings.TrimSpace(w.T))
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// parseSignatures finds the numbers that stand next to "RS" in text read
// from the screen. The tablet keeps the first that is a real signature.
func parseSignatures(text string) []int {
	var out []int
	seen := map[int]bool{}
	for _, re := range []*regexp.Regexp{reScanSigA, reScanSigB, reScanSigC} {
		for _, m := range re.FindAllStringSubmatch(strings.ReplaceAll(text, "\n", " \n "), 8) {
			digits := strings.NewReplacer(",", "", ".", "", " ", "").Replace(m[1])
			n, err := strconv.Atoi(digits)
			if err != nil || n < 1000 || n > 9999999 || seen[n] {
				continue
			}
			seen[n] = true
			out = append(out, n)
		}
	}
	return out
}

// ocrPage is what was made of one picture of the game.
type ocrPage struct {
	Text  string   // everything on screen, row by row, from the Windows text reader
	Title *ocrWord // the panel's RESULTS title, if it is showing
	Ink   *inkMap  // the corner under that title as black-and-white dots: only the numbers
	InkX  float64  // where that corner starts in the picture
	InkY  float64
}

var rePanelNumber = regexp.MustCompile(`^[+\-]?[0-9]+(?:\.[0-9]+)?%?$`)

// panelNumber reads one word from the panel as a number, or reports that it
// is not one. A pointer the game draws beside a number is not part of it.
func panelNumber(word string) (v float64, signed, percent, ok bool) {
	w := strings.Trim(strings.TrimSpace(word), "<>")
	if !rePanelNumber.MatchString(w) {
		return 0, false, false, false
	}
	percent = strings.HasSuffix(w, "%")
	signed = w[0] == '+' || w[0] == '-'
	v, ok = scanNumber(strings.TrimLeft(strings.TrimSuffix(w, "%"), "+-"))
	return v, signed, percent, ok
}

// panelRow is the rock's own number on one line of the panel: the last one
// on the line. A laser's bonus ("+25%") can stand before it.
type panelRow struct {
	v       float64
	percent bool
	right   float64 // where the number ends
	mid     float64 // the line's middle, top to bottom
	h       float64
	text    string
}

// panelRows reads every line of the ink picture and keeps those that end in
// a plain number.
func (m *inkMap) panelRows() []panelRow {
	var rows []panelRow
	for _, line := range m.inkLines() {
		words := m.inkText(line)
		var texts []string
		for _, w := range words {
			texts = append(texts, w.T)
		}
		// From the right: skip the pointer, take the first number.
		for i := len(words) - 1; i >= 0; i-- {
			w := words[i]
			if strings.Trim(w.T, "<>") == "" {
				continue
			}
			v, signed, percent, ok := panelNumber(w.T)
			if ok && !signed {
				right := w.X + w.W
				if strings.HasSuffix(w.T, "<") { // a pointer read as part of the word
					right -= 1.2 * w.H
				}
				rows = append(rows, panelRow{v: v, percent: percent, right: right, mid: float64(line.y0+line.y1) / 2, h: float64(line.y1 - line.y0), text: strings.Join(texts, " ")})
			}
			break
		}
	}
	return rows
}

// panelFromInk finds the rock in the ink picture: lines one under the other,
// evenly spaced, their numbers ending at the same place: a mass, then a
// percentage (the resistance), then the instability. Anything else that got
// into the picture (a bar, another panel's title) does not fit that.
//
// The mass and the resistance are what the Break screen cannot do without.
// The instability is passed on when it reads and left out when it does not
// (the game draws a high one in red, which is not read yet).
func (m *inkMap) panelFromInk() (mass float64, res, inst *float64, ok bool) {
	rows := m.panelRows()
	for i := 0; i+1 < len(rows); i++ {
		a, b := rows[i], rows[i+1]
		h := math.Max(a.h, b.h)
		if a.percent || !b.percent || a.v <= 0 || a.v >= 1e8 || b.v > 100 {
			continue
		}
		d1 := b.mid - a.mid
		if math.Abs(a.right-b.right) > 0.7*h || d1 < h || d1 > 4*h {
			continue
		}
		rv := b.v
		if i+2 < len(rows) {
			c := rows[i+2]
			if !c.percent && c.v < 1e6 && math.Abs(b.right-c.right) <= 0.7*h && math.Abs(c.mid-b.mid-d1) <= 0.4*h {
				iv := c.v
				inst = &iv
			}
		}
		return a.v, &rv, inst, true
	}
	return 0, nil, nil, false
}

// readingOf turns a page into a reading: signatures from the text, and the
// rock from the numbers under the panel's title. The rock comes from nowhere
// else: a "resistance" picked out of loose text on the screen is as likely
// to be a cockpit display's as the rock's.
func readingOf(p ocrPage) (ScanReading, bool) {
	r := ScanReading{Sigs: parseSignatures(p.Text)}
	if p.Title != nil && p.Ink != nil {
		if mass, res, inst, ok := p.Ink.panelFromInk(); ok {
			r.Mass, r.Res, r.Inst = mass, res, inst
		}
	}
	return r, !r.empty()
}

// describe is the page as text, for the diagnostics page and -readimage.
func (p ocrPage) describe() string {
	var b strings.Builder
	b.WriteString(p.Text)
	if p.Title != nil && p.Ink != nil {
		b.WriteString("\n[RESULTS title found; number lines under it, as read here]\n")
		for _, row := range p.Ink.panelRows() {
			b.WriteString(row.text + "\n")
		}
	}
	return b.String()
}

// screenReader takes a picture of the window in front, if its title contains
// title, and reads it.
type screenReader interface {
	Read(title string) (page ocrPage, inFront bool, err error)
	Close()
}

type autoReadDiag struct {
	On        bool   `json:"on"`
	Supported bool   `json:"supported"`
	State     string `json:"state"`
	Reads     int    `json:"reads"`
	LastAt    int64  `json:"lastAt"`
	LastText  string `json:"lastText"` // what the text reader saw last, kept in memory only
}

type autoReader struct {
	mu   sync.Mutex
	diag autoReadDiag
}

func (ar *autoReader) set(fn func(*autoReadDiag)) {
	ar.mu.Lock()
	defer ar.mu.Unlock()
	fn(&ar.diag)
}

func (ar *autoReader) copy() autoReadDiag {
	if ar == nil {
		return autoReadDiag{}
	}
	ar.mu.Lock()
	defer ar.mu.Unlock()
	return ar.diag
}

// miningSeat reports whether the game says the player's seat is in mining or
// scanning mode.
func (l *Live) miningSeat() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	switch l.frame.GetActor().GetState().GetOperatorMode() {
	case pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_MINING, pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_SCANNING:
		return true
	}
	return false
}

func (l *Live) setScan(r ScanReading) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.scanSeq++
	r.Seq = l.scanSeq
	l.scan = &r
	l.statusSeq++
}

const (
	autoReadEvery = 1200 * time.Millisecond
	autoReadTitle = "Star Citizen"
)

// runAutoRead reads scans for as long as the setting is on.
func (a *App) runAutoRead(ctx context.Context) {
	ar := a.autoRead
	ar.set(func(d *autoReadDiag) { d.Supported = autoReadSupported; d.State = "Switched off" })
	if !autoReadSupported {
		ar.set(func(d *autoReadDiag) { d.State = "Only available when the helper runs on Windows" })
		return
	}
	var sr screenReader
	stop := func() {
		if sr != nil {
			sr.Close()
			sr = nil
		}
	}
	defer stop()
	var prev ScanReading // the last thing seen, to ask for the same numbers twice
	var sent ScanReading // the last thing passed on
	retryAt := time.Time{}
	tick := time.NewTicker(autoReadEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		var on bool
		title := autoReadTitle
		a.cfg.view(func(c *Config) {
			on = c.AutoRead
			if c.AutoReadWindow != "" {
				title = c.AutoReadWindow
			}
		})
		state := func(s string) { ar.set(func(d *autoReadDiag) { d.On, d.State = on, s }) }
		if !on {
			stop()
			ar.set(func(d *autoReadDiag) { d.On, d.State, d.LastText = false, "Switched off", "" })
			continue
		}
		if !a.live.miningSeat() {
			state("Waiting for your seat to be in mining or scanning mode")
			prev = ScanReading{}
			continue
		}
		if sr == nil {
			if time.Now().Before(retryAt) {
				continue
			}
			var err error
			if sr, err = newScreenReader(); err != nil {
				sr = nil
				retryAt = time.Now().Add(20 * time.Second)
				state("Could not start the Windows text reader: " + err.Error())
				continue
			}
		}
		page, inFront, err := sr.Read(title)
		if err != nil {
			stop()
			retryAt = time.Now().Add(10 * time.Second)
			state("Reading failed: " + err.Error())
			continue
		}
		if !inFront {
			state("Waiting for the game window to be in front")
			prev = ScanReading{}
			continue
		}
		text := page.describe()
		if len(text) > 4000 {
			text = text[:4000]
		}
		ar.set(func(d *autoReadDiag) {
			d.On, d.State, d.LastText, d.LastAt = true, "Reading the game window", text, time.Now().UnixMilli()
			d.Reads++
		})
		r, ok := readingOf(page)
		if !ok {
			prev = ScanReading{}
			continue
		}
		// One misread digit must not reach the tablet: the same numbers have
		// to be seen twice in a row.
		if !r.same(prev) {
			prev = r
			continue
		}
		if r.same(sent) {
			continue
		}
		sent = r
		r.At = time.Now().UnixMilli()
		a.live.setScan(r)
	}
}
