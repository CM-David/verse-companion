package main

import (
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestParseSignatures(t *testing.T) {
	cases := map[string][]int{
		"MINING SCAN · 17,200 RS\nIce\n4 rocks": {17200},
		"RS 3170\nUNKNOWN":                      {3170},
		"12,680 RS\nMASS 28650":                 {12680},
		"SCANNING\n2 21,350\nNO TARGET":         {21350}, // the scanner's tag has no RS, only the comma
		"9 19,275 1 GSAF":                       {19275},
		"MASS: 4691\n51.5K\n1652 5.0km":         nil,
		"INSTABILITY 245.12\nRS":                nil, // a signature is on the same line as its RS
		"INST 245.12 RS":                        nil, // and is a whole number
		"CARS 4000\nQUANTUM DRIVE 42 km":        nil,
	}
	for text, want := range cases {
		got := parseSignatures(text)
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("parseSignatures(%q) = %v, want %v", text, got, want)
		}
	}
}

func TestPanelNumber(t *testing.T) {
	for word, want := range map[string]float64{"2885": 2885, "41%": 41, "198.04": 198.04, "0.11": 0.11, "8712<": 8712, "+25%": 25, "-35%": 35} {
		if v, _, _, ok := panelNumber(word); !ok || v != want {
			t.Errorf("panelNumber(%q) = %v, %v", word, v, ok)
		}
	}
	for _, word := range []string{"EASY", "?", "87?2", "+?%", "%", "", "<", "1.1.8"} {
		if _, _, _, ok := panelNumber(word); ok {
			t.Errorf("panelNumber(%q) should not be a number", word)
		}
	}
	if _, signed, percent, _ := panelNumber("+25%"); !signed || !percent {
		t.Error("panelNumber does not see the sign and the percent of +25%")
	}
}

func TestRowsTextAndReadings(t *testing.T) {
	rows := rowsText([]ocrWord{{"28650", 900, 101, 60, 20}, {"INSTABILITY", 500, 160, 110, 20}, {"MASS", 500, 100, 50, 20}, {"32%", 930, 131, 30, 20}, {"245.12", 890, 159, 70, 20}, {"RESISTANCE", 500, 130, 100, 20}, {"RS", 380, 40, 25, 20}, {"12,680", 300, 41, 70, 20}})
	if want := "12,680 RS\nMASS 28650\nRESISTANCE 32%\nINSTABILITY 245.12\n"; rows != want {
		t.Errorf("rowsText: got %q", rows)
	}
	// Loose text is never taken for the rock: a cockpit display can say
	// "RESISTANCE: 0.01" too.
	if r, _ := readingOf(ocrPage{Text: "POWER TRANSFER RESISTANCE: 0.01\nMASS: 4057\nRESISTANCE 12%"}); r.Mass != 0 || r.Res != nil {
		t.Errorf("a rock was read from loose text: %+v", r)
	}
	a, b := ScanReading{Mass: 1, Sigs: []int{3170}}, ScanReading{Mass: 1, Sigs: []int{4300}}
	if a.same(b) || !a.same(a) {
		t.Error("same() does not compare signatures")
	}
}

// Panels cut from screenshots (game 5.0, 2560x1440), most of an Argo MOLE, as the
// worker hands them over: only the number-coloured dots. lines are the three
// number lines as drawn, "<" being the pointer the game puts beside one.
// Shots 1 to 6 are from the pilot's seat, 7 to 11 from the mining turrets.
var moleShots = []struct {
	file            string
	lines           [3]string
	mass, res, inst float64
}{
	{"mole-1.png", [3]string{"29383", "0%", "36.37<"}, 29383, 0, 36.37},
	{"mole-4.png", [3]string{"3864", "20%<", "10.22"}, 3864, 20, 10.22},
	{"mole-5.png", [3]string{"11954", "22%<", "25.60"}, 11954, 22, 25.60},
	{"mole-6.png", [3]string{"2477", "1%<", "0.69"}, 2477, 1, 0.69},
	{"mole-7.png", [3]string{"4057<", "+~%1%", "-35%0.93"}, 4057, 1, 0.93}, // "24" runs together
	{"mole-8.png", [3]string{"8712<", "+25%1%", "-35%1.18"}, 8712, 1, 1.18},
	{"mole-9.png", [3]string{"4057<", "+~%1%", "-35%0.93"}, 4057, 1, 0.93},
	{"mole-10.png", [3]string{"8712<", "+25%1%", "-35%1.18"}, 8712, 1, 1.18},
	{"mole-11.png", [3]string{"8712<", "+25%1%", "-35%1.18"}, 8712, 1, 1.18},
	// A MISC Prospector. Its instability was drawn in red, which is not read:
	// -1 stands for "left out".
	{"prospector-15.png", [3]string{"4691", "41%", ""}, 4691, 41, -1},
	{"prospector-16.png", [3]string{"6791~", "51%", ""}, 6791, 51, -1}, // a speck after the mass
}

func loadInk(t testing.TB, file string) *inkMap {
	t.Helper()
	f, err := os.Open(filepath.Join("testdata", "autoread", file))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	return inkOf(img)
}

// labelled names the characters of a shot's number lines: each of the three
// is the next line of the picture with that many characters on it.
func labelled(m *inkMap, lines [3]string) (kinds []glyphKind, found int) {
	next := 0
	for _, line := range m.inkLines() {
		if next >= len(lines) {
			break
		}
		glyphs := m.glyphsIn(line)
		// One speck in front of a line is forgiven.
		if len(glyphs) > 1 && glyphs[0].y1-glyphs[0].y0 <= 4 && glyphs[0].x1-glyphs[0].x0 <= 4 && glyphs[1].x0-glyphs[0].x1 > 3 {
			glyphs = glyphs[1:]
		}
		// The line is the next of the three that has this many characters.
		want := ""
		for i := next; i < len(lines); i++ {
			if len(lines[i]) == len(glyphs) {
				want, next = lines[i], i+1
				break
			}
		}
		if want == "" {
			continue
		}
		found++
		lineH := float64(line.y1 - line.y0)
		for i, g := range glyphs {
			h := float64(g.y1 - g.y0)
			if h <= 0.45*lineH || want[i] == '~' {
				continue // small marks are told by size and place, not shape; '~' is one to leave out
			}
			kinds = append(kinds, glyphKind{ch: want[i], aspect: float64(g.x1-g.x0) / h, shape: m.shapeOf(g)})
		}
	}
	// Shapes are only learnt from a shot whose lines were all found. With a
	// line missing, the ones that were found may have been given another
	// line's characters, and one wrong name spoils the reading of others.
	named := 0
	for _, l := range lines {
		if l != "" {
			named++
		}
	}
	if found != named {
		return nil, found
	}
	return kinds, found
}

func wantOf(mass, res, inst float64) string {
	if inst < 0 {
		return fmt.Sprintf("%v / %v / unread", mass, res)
	}
	return fmt.Sprintf("%v / %v / %v", mass, res, inst)
}

func shotResult(m *inkMap) string {
	mass, res, inst, ok := m.panelFromInk()
	if !ok {
		return "nothing"
	}
	if inst == nil {
		return fmt.Sprintf("%v / %v / unread", mass, *res)
	}
	return fmt.Sprintf("%v / %v / %v", mass, *res, *inst)
}

// Every shot, read with the shapes the program ships with.
func TestPanelFromScreenshots(t *testing.T) {
	right := 0
	for _, s := range moleShots {
		want := wantOf(s.mass, s.res, s.inst)
		switch got := shotResult(loadInk(t, s.file)); got {
		case want:
			right++
		case "nothing":
			t.Logf("%s: not read", s.file)
		case wantOf(s.mass, s.res, -1):
			t.Logf("%s: instability not read", s.file)
		default:
			t.Errorf("%s: read %s, want %s", s.file, got, want)
		}
	}
	// These are the shots the shapes were learnt from, so most should read in full.
	if right < len(moleShots)-3 {
		t.Errorf("only %d of %d shots read", right, len(moleShots))
	}
	// A panel over snow: the numbers cannot be told from the ground yet.
	// Reading nothing is right; reading something would be a guess.
	if got := shotResult(loadInk(t, "mole-2.png")); got != "nothing" {
		t.Errorf("mole-2.png (snow): read %s, want nothing", got)
	}
}

// The honest check: each shot read with shapes learnt from the other shots
// only. A shot may come back as nothing; it must never come back wrong.
func TestPanelLeaveOneOut(t *testing.T) {
	shipped := glyphKinds
	defer func() { glyphKinds = shipped }()
	right := 0
	for i, s := range moleShots {
		glyphKinds = nil
		for j, o := range moleShots {
			if j == i {
				continue
			}
			k, _ := labelled(loadInk(t, o.file), o.lines)
			glyphKinds = append(glyphKinds, k...)
		}
		want := wantOf(s.mass, s.res, s.inst)
		m := loadInk(t, s.file)
		got := shotResult(m)
		switch got {
		case want:
			right++
		case "nothing":
			var rows []string
			for _, r := range m.panelRows() {
				rows = append(rows, r.text)
			}
			t.Logf("%s: not read without its own shapes (lines: %s)", s.file, strings.Join(rows, " | "))
		case wantOf(s.mass, s.res, -1):
			t.Logf("%s: instability not read without its own shapes", s.file)
		default:
			t.Errorf("%s: read %s without its own shapes, want %s", s.file, got, want)
		}
	}
	// With nine shots of five rocks there are too few examples of each digit
	// for many unseen panels to read. What this test holds the reader to is
	// that an unseen panel comes back as nothing, not as a wrong number.
	t.Logf("%d of %d shots read right from the other shots' shapes", right, len(moleShots))
}

// Writes autoread_glyphdata.go from the shots above:
//
//	VC_WRITE_GLYPHS=1 go test -run TestWriteGlyphData
func TestWriteGlyphData(t *testing.T) {
	if os.Getenv("VC_WRITE_GLYPHS") == "" {
		t.Skip("set VC_WRITE_GLYPHS=1 to rewrite autoread_glyphdata.go")
	}
	var b strings.Builder
	b.WriteString("package main\n\n// The shapes of the scan panel's characters, taken from screenshots of an\n// Argo MOLE in game 5.0 at 2560x1440: the pilot's seat (a narrow face) and the\n// mining turrets (a wider one). Each is a grid, glyphCols by glyphRows, of how\n// dark that part of the character is. Written by TestWriteGlyphData from the\n// pictures in testdata/autoread: do not edit by hand.\nvar glyphKinds = []glyphKind{\n")
	n := 0
	for _, s := range moleShots {
		kinds, found := labelled(loadInk(t, s.file), s.lines)
		if found != 3 && s.inst >= 0 {
			t.Logf("%s: only %d of its 3 lines were found", s.file, found)
		}
		for _, k := range kinds {
			b.WriteString("\t{'" + string(k.ch) + "', " + strconv.FormatFloat(k.aspect, 'f', 3, 64) + ", glyphShape{")
			for i, v := range k.shape {
				if i > 0 {
					b.WriteString(", ")
				}
				b.WriteString(strconv.FormatFloat(v, 'f', 2, 64))
			}
			b.WriteString("}},\n")
			n++
		}
	}
	b.WriteString("}\n")
	if err := os.WriteFile("autoread_glyphdata.go", []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote %d shapes", n)
}
