package main

import (
	"image"
	"math"
	"sort"
	"strconv"
	"strings"
)

// Reading the digits of the scan panel.
//
// The text reader built into Windows finds the panel's title well but is
// poor at the numbers under it: it takes the game's blocky digits for
// letters and leaves short percentages out altogether. So the numbers are
// read here instead. The worker sends a small black-and-white picture of the
// panel with only the number-coloured dots left in; this file cuts it into
// lines and characters and matches each character against the shapes of the
// game's own digits.

// inkMap is a black-and-white picture: how dark each dot is, 0 (paper) to 1.
type inkMap struct {
	W, H int
	Px   []float64
}

func inkOf(img image.Image) *inkMap {
	b := img.Bounds()
	m := &inkMap{W: b.Dx(), H: b.Dy(), Px: make([]float64, b.Dx()*b.Dy())}
	for y := 0; y < m.H; y++ {
		for x := 0; x < m.W; x++ {
			r, g, bl, _ := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			m.Px[y*m.W+x] = 1 - float64(r+g+bl)/(3*65535)
		}
	}
	return m
}

func (m *inkMap) at(x, y int) float64 {
	if x < 0 || y < 0 || x >= m.W || y >= m.H {
		return 0
	}
	return m.Px[y*m.W+x]
}

// A dot this dark or darker is part of a character. On the worker's scale
// that is a green of about 217: the numbers are 250, the labels' brightest
// dots 211.
const inkDark = 0.70

// box is a rectangle in an inkMap, right and bottom not included.
type box struct{ x0, y0, x1, y1 int }

// inkLines finds the lines of writing: runs of rows that hold dark dots.
func (m *inkMap) inkLines() []box {
	var out []box
	start := -1
	for y := 0; y <= m.H; y++ {
		has := false
		if y < m.H {
			for x := 0; x < m.W; x++ {
				if m.Px[y*m.W+x] >= inkDark {
					has = true
					break
				}
			}
		}
		if has && start < 0 {
			start = y
		}
		if !has && start >= 0 {
			if y-start >= 4 { // lower than that is a rule or specks
				out = append(out, box{0, start, m.W, y})
			}
			start = -1
		}
	}
	return out
}

// glyphsIn cuts one line into characters: runs of columns that hold dark
// dots, each trimmed to its own top and bottom.
func (m *inkMap) glyphsIn(line box) []box {
	var out []box
	start := -1
	for x := line.x0; x <= line.x1; x++ {
		has := false
		if x < line.x1 {
			for y := line.y0; y < line.y1; y++ {
				if m.Px[y*m.W+x] >= inkDark {
					has = true
					break
				}
			}
		}
		if has && start < 0 {
			start = x
		}
		if !has && start >= 0 {
			g := box{start, line.y1, x, line.y0}
			for y := line.y0; y < line.y1; y++ {
				for xx := start; xx < x; xx++ {
					if m.Px[y*m.W+xx] >= inkDark {
						if y < g.y0 {
							g.y0 = y
						}
						if y+1 > g.y1 {
							g.y1 = y + 1
						}
					}
				}
			}
			out = append(out, g)
			start = -1
		}
	}
	return out
}

// Characters are compared on a small grid, whatever size they were drawn at.
const (
	glyphCols = 7
	glyphRows = 10
)

type glyphShape [glyphCols * glyphRows]float64

// soft is how dark the picture is at a place between dots.
func (m *inkMap) soft(x, y float64) float64 {
	x -= 0.5
	y -= 0.5
	x0, y0 := math.Floor(x), math.Floor(y)
	fx, fy := x-x0, y-y0
	ix, iy := int(x0), int(y0)
	return m.at(ix, iy)*(1-fx)*(1-fy) + m.at(ix+1, iy)*fx*(1-fy) + m.at(ix, iy+1)*(1-fx)*fy + m.at(ix+1, iy+1)*fx*fy
}

// A character is laid on the grid in a cell of this shape, so that a narrow
// "1" stays a stroke in the middle and is not stretched into a block.
const glyphCellAspect = 0.72

// shapeOf spreads a character over the grid: each cell holds how dark that
// part of the character is, from 0 for its lightest part to 1 for its
// darkest. (dx, dy) nudges the grid by part of a dot.
func (m *inkMap) shapeAt(g box, dx, dy float64) glyphShape {
	var s glyphShape
	w, h := float64(g.x1-g.x0), float64(g.y1-g.y0)
	cw := math.Max(w, glyphCellAspect*h)
	left := float64(g.x0) - (cw-w)/2 + dx
	top := float64(g.y0) + dy
	const sub = 3 // samples per cell, each way
	lo, hi := math.Inf(1), math.Inf(-1)
	for r := 0; r < glyphRows; r++ {
		for c := 0; c < glyphCols; c++ {
			sum := 0.0
			for sy := 0; sy < sub; sy++ {
				for sx := 0; sx < sub; sx++ {
					fx := left + (float64(c)+(float64(sx)+0.5)/sub)/glyphCols*cw
					fy := top + (float64(r)+(float64(sy)+0.5)/sub)/glyphRows*h
					sum += m.soft(fx, fy)
				}
			}
			v := sum / (sub * sub)
			s[r*glyphCols+c] = v
			lo, hi = math.Min(lo, v), math.Max(hi, v)
		}
	}
	if hi-lo > 0.05 {
		for i := range s {
			s[i] = (s[i] - lo) / (hi - lo)
		}
	}
	return s
}

func (m *inkMap) shapeOf(g box) glyphShape { return m.shapeAt(g, 0, 0) }

// art draws a shape with characters, darkest "#", for looking at.
func (s glyphShape) art() string {
	var b strings.Builder
	for r := 0; r < glyphRows; r++ {
		for c := 0; c < glyphCols; c++ {
			v := s[r*glyphCols+c]
			switch {
			case v >= 0.66:
				b.WriteByte('#')
			case v >= 0.33:
				b.WriteByte('+')
			case v >= 0.12:
				b.WriteByte('.')
			default:
				b.WriteByte(' ')
			}
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// The game's digits are built like a calculator's, from strokes: 3, 5, 6, 8,
// 9 and 0 differ from one another by a single stroke at the left or right
// edge, or across the middle. Those five places count for much more than the
// rest of the grid, which blur and bloom change from one frame to the next.
var strokeZones = [5][4]int{ // first column, last column, first row, last row
	{0, 1, 2, 3}, // upper left
	{0, 1, 6, 7}, // lower left
	{5, 6, 2, 3}, // upper right
	{5, 6, 6, 7}, // lower right
	{2, 4, 4, 5}, // middle
}

func (s glyphShape) strokes() (z [5]float64) {
	for i, r := range strokeZones {
		n := 0
		for row := r[2]; row <= r[3]; row++ {
			for col := r[0]; col <= r[1]; col++ {
				z[i] += s[row*glyphCols+col]
				n++
			}
		}
		z[i] /= float64(n)
	}
	return z
}

const strokeWeight = 1.2

func (s glyphShape) distance(o glyphShape) float64 {
	d := 0.0
	for i := range s {
		d += math.Abs(s[i] - o[i])
	}
	d /= float64(len(s))
	a, b := s.strokes(), o.strokes()
	z := 0.0
	for i := range a {
		z += math.Abs(a[i] - b[i])
	}
	return d + strokeWeight*z/float64(len(a))
}

// A character the panel can show, with its shape and how wide it is for its height.
type glyphKind struct {
	ch     byte
	aspect float64 // width / height as drawn
	shape  glyphShape
}

// readGlyph names the character in a box, with how sure it is: the distance
// to the best match (lower is surer) and to the runner-up. lineH is the
// height of the line it stands in.
func (m *inkMap) readGlyph(g box, line box) (ch byte, best, second float64) {
	w, h := float64(g.x1-g.x0), float64(g.y1-g.y0)
	lineH := float64(line.y1 - line.y0)
	// Small marks are told apart by size and place, not by shape.
	if h <= 0.45*lineH {
		mid := (float64(g.y0+g.y1)/2 - float64(line.y0)) / lineH
		switch {
		case mid > 0.72 && w <= 0.45*lineH:
			return '.', 0, 1
		case mid > 0.3 && mid < 0.7 && w >= 1.2*h:
			return '-', 0, 1
		}
		return '?', 1, 1
	}
	// The same character lands a little differently on the screen's dots
	// each time, so it is tried nudged half a dot each way as well.
	var shapes []glyphShape
	for _, dy := range []float64{-0.5, 0, 0.5} {
		for _, dx := range []float64{-0.5, 0, 0.5} {
			shapes = append(shapes, m.shapeAt(g, dx, dy))
		}
	}
	aspect := w / h
	ch, best, second = '?', math.Inf(1), math.Inf(1)
	for _, k := range glyphKinds {
		d := math.Inf(1)
		for _, shape := range shapes {
			d = math.Min(d, shape.distance(k.shape))
		}
		d += 0.6 * math.Abs(aspect-k.aspect)
		if d < best {
			if k.ch != ch {
				second = best
			}
			ch, best = k.ch, d
		} else if d < second && k.ch != ch {
			second = d
		}
	}
	return ch, best, second
}

// inkText reads one line of the panel as words of characters. Unsure
// characters come back as '?'.
func (m *inkMap) inkText(line box) []ocrWord {
	glyphs := m.glyphsIn(line)
	lineH := float64(line.y1 - line.y0)
	var words []ocrWord
	var cur []byte
	var first, prev box
	flush := func() {
		if len(cur) > 0 {
			words = append(words, ocrWord{T: string(cur), X: float64(first.x0), Y: float64(line.y0), W: float64(prev.x1 - first.x0), H: lineH})
		}
		cur = nil
	}
	for _, g := range glyphs {
		// A wide gap starts a new word.
		if len(cur) > 0 && float64(g.x0-prev.x1) > 0.75*lineH {
			flush()
		}
		if len(cur) == 0 {
			first = g
		}
		ch, best, second := m.readGlyph(g, line)
		if best > glyphSureEnough || second-best < glyphClearBy {
			ch = '?'
		}
		// A small mark that is neither a point nor a minus is a speck: a star
		// or a bit of rock shining through. It is left out, not counted as a
		// character that could not be read.
		if ch == '?' && float64(g.y1-g.y0) <= 0.45*lineH {
			continue
		}
		cur = append(cur, ch)
		prev = g
	}
	flush()
	return words
}

// How sure a match has to be. Set from the hold-one-out test: the loosest
// values at which no held-out screenshot was read wrong (at 0.02 a turret's
// 0 was taken for an 8).
const (
	glyphSureEnough = 0.30 // a best match worse than this is not believed
	glyphClearBy    = 0.03 // nor one that is this close to another character
)

// inkWords reads every line of the picture, with places in the game picture
// (x0, y0 is where the ink picture starts there).
func (m *inkMap) inkWords(x0, y0 float64) []ocrWord {
	var out []ocrWord
	for _, line := range m.inkLines() {
		for _, w := range m.inkText(line) {
			w.X += x0
			w.Y += y0
			out = append(out, w)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Y < out[j].Y })
	return out
}

// glyphDump draws every character found, for making and checking the shapes.
func (m *inkMap) glyphDump() string {
	var b strings.Builder
	for li, line := range m.inkLines() {
		for gi, g := range m.glyphsIn(line) {
			ch, best, second := m.readGlyph(g, line)
			b.WriteString("line " + itoa(li) + " glyph " + itoa(gi) + "  " + itoa(g.x1-g.x0) + "x" + itoa(g.y1-g.y0) +
				"  read '" + string(ch) + "'  best " + ftoa(best) + " next " + ftoa(second) + "\n")
			b.WriteString(m.shapeOf(g).art())
		}
	}
	return b.String()
}

// glyphSamples writes out the shapes of characters whose names are given:
// labels maps a line's number to the characters on it, left to right, with
// '~' for one to leave out. This is how the shapes in glyphKinds were made
// from screenshots.
func (m *inkMap) glyphSamples(labels map[int]string) string {
	var b strings.Builder
	for li, line := range m.inkLines() {
		want, ok := labels[li]
		if !ok {
			continue
		}
		glyphs := m.glyphsIn(line)
		if len(glyphs) != len(want) {
			b.WriteString("MISMATCH line " + itoa(li) + ": " + itoa(len(glyphs)) + " characters found, " + itoa(len(want)) + " named\n")
			continue
		}
		lineH := float64(line.y1 - line.y0)
		for gi, g := range glyphs {
			ch := want[gi]
			h := float64(g.y1 - g.y0)
			if ch == '~' || ch == '.' || ch == '-' || h <= 0.45*lineH {
				continue // small marks are told by size and place, not shape
			}
			b.WriteString("SAMPLE\t" + string(ch) + "\t" + ftoa(float64(g.x1-g.x0)/h))
			for _, v := range m.shapeOf(g) {
				b.WriteString("\t" + strconv.FormatFloat(v, 'f', 2, 64))
			}
			b.WriteByte('\n')
		}
	}
	return b.String()
}

func itoa(n int) string { return strconv.Itoa(n) }
func ftoa(f float64) string {
	if math.IsInf(f, 0) {
		return "inf"
	}
	return strconv.FormatFloat(f, 'f', 3, 64)
}
