//go:build windows

package main

import (
	"bufio"
	"bytes"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const autoReadSupported = true

// The worker is a PowerShell script, because the text reader built into
// Windows is easiest to reach from there. It runs hidden, only while
// auto-read is on, and talks to the helper over its own input and output.
//
//go:embed autoread.ps1
var autoReadScript string

type psReader struct {
	cmd   *exec.Cmd
	in    io.WriteCloser
	lines chan string
}

type psAnswer struct {
	Ready *bool     `json:"ready"`
	OK    bool      `json:"ok"`
	Front bool      `json:"front"`
	Text  string    `json:"text"`
	Words [][]any   `json:"words"`
	Title []float64 `json:"title"`
	Ink   string    `json:"ink"`
	InkAt []float64 `json:"inkAt"`
	Error string    `json:"error"`
}

func newScreenReader() (screenReader, error) {
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	exe := filepath.Join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	// The script is too long to hand over on the command line, so it is put
	// in a temporary file, which is removed as soon as PowerShell has read it.
	f, err := os.CreateTemp("", "versecompanion-autoread-*.ps1")
	if err != nil {
		return nil, err
	}
	script := f.Name()
	defer os.Remove(script)
	_, err = f.WriteString("\uFEFF" + autoReadScript)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(exe, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	r := &psReader{cmd: cmd, in: in, lines: make(chan string, 4)}
	go func() {
		sc := bufio.NewScanner(out)
		sc.Buffer(make([]byte, 64<<10), 4<<20)
		for sc.Scan() {
			r.lines <- sc.Text()
		}
		close(r.lines)
		cmd.Wait()
	}()
	// Loading the text reader takes a few seconds the first time.
	a, err := r.answer(40 * time.Second)
	if err == nil && (a.Ready == nil || !*a.Ready) {
		err = errors.New(strings.TrimSpace(a.Error))
		if a.Error == "" {
			err = errors.New("the text reader did not start")
		}
	}
	if err != nil {
		r.Close()
		return nil, err
	}
	return r, nil
}

func (r *psReader) answer(wait time.Duration) (psAnswer, error) {
	var a psAnswer
	for {
		select {
		case line, ok := <-r.lines:
			if !ok {
				return a, errors.New("the text reader stopped")
			}
			// Anything that is not one of our answers is noise from PowerShell.
			if !strings.HasPrefix(line, "{") {
				continue
			}
			if err := json.Unmarshal([]byte(line), &a); err != nil {
				return a, errors.New("the text reader's answer could not be understood")
			}
			return a, nil
		case <-time.After(wait):
			return a, errors.New("the text reader took too long")
		}
	}
}

func (r *psReader) Read(title string) (ocrPage, bool, error) {
	return r.ask("read", title)
}

// readImageFile reads the text in a picture file, to check what the reader
// makes of a screenshot.
func readImageFile(path string) (ocrPage, error) {
	sr, err := newScreenReader()
	if err != nil {
		return ocrPage{}, err
	}
	defer sr.Close()
	page, _, err := sr.(*psReader).ask("file", path)
	return page, err
}

func (r *psReader) ask(what, arg string) (ocrPage, bool, error) {
	arg = strings.NewReplacer("\t", " ", "\r", " ", "\n", " ").Replace(arg)
	if _, err := io.WriteString(r.in, what+"\t"+arg+"\n"); err != nil {
		return ocrPage{}, false, errors.New("the text reader stopped")
	}
	a, err := r.answer(30 * time.Second)
	if err != nil {
		return ocrPage{}, false, err
	}
	if !a.OK {
		return ocrPage{}, false, errors.New(strings.TrimSpace(a.Error))
	}
	// Words come with their places: put them back together row by row.
	toWords := func(list [][]any) []ocrWord {
		var out []ocrWord
		for _, w := range list {
			if len(w) != 5 {
				continue
			}
			t, _ := w[0].(string)
			n := func(i int) float64 { v, _ := w[i].(float64); return v }
			out = append(out, ocrWord{T: t, X: n(1), Y: n(2), W: n(3), H: n(4)})
		}
		return out
	}
	page := ocrPage{Text: a.Text}
	if words := toWords(a.Words); len(words) > 0 {
		page.Text = rowsText(words)
	}
	if len(a.Title) == 4 {
		page.Title = &ocrWord{T: "SCAN RESULTS", X: a.Title[0], Y: a.Title[1], W: a.Title[2], H: a.Title[3]}
	}
	if a.Ink != "" && len(a.InkAt) == 2 {
		if raw, err := base64.StdEncoding.DecodeString(a.Ink); err == nil {
			if img, err := png.Decode(bytes.NewReader(raw)); err == nil {
				page.Ink, page.InkX, page.InkY = inkOf(img), a.InkAt[0], a.InkAt[1]
			}
		}
	}
	if a.Ink != "" && len(a.InkAt) == 2 {
		if raw, err := base64.StdEncoding.DecodeString(a.Ink); err == nil {
			if img, err := png.Decode(bytes.NewReader(raw)); err == nil {
				page.Ink, page.InkX, page.InkY = inkOf(img), a.InkAt[0], a.InkAt[1]
			}
		}
	}
	return page, a.Front, nil
}

// saveInk writes the ink picture as a PNG, for the tests' sample panels.
func saveInk(m *inkMap, path string) error {
	img := image.NewGray(image.Rect(0, 0, m.W, m.H))
	for i, v := range m.Px {
		img.Pix[i] = uint8(255 - v*255)
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return png.Encode(f, img)
}

func (r *psReader) Close() {
	io.WriteString(r.in, "quit\n")
	r.in.Close()
	done := make(chan struct{})
	go func() {
		for range r.lines {
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		r.cmd.Process.Kill()
	}
}
