package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Game.log is an optional second source. It only adds things about the
// player's own session that the telemetry stream does not carry: contract
// results, blueprints received and what was bought or sold.

var (
	reNotif    = regexp.MustCompile(`Added notification "([^"]*)`)
	reJoinPU   = regexp.MustCompile(`<Join PU> address\[[^\]]*\] port\[\d*\] shard\[([^\]]+)\]`)
	reShopReq  = regexp.MustCompile(`<CEntityComponent\w+::Send(\w*?)(Buy|Sell)Request>.*?shopId\[(\d+)\].*?shopName\[([^\]]*)\].*?price\[([\d.]+)\].*?itemName\[([^\]]*)\](?:.*?quantity\[(\d+)\])?`)
	reMarkup   = regexp.MustCompile(`<[^>]+>`)
	reContract = regexp.MustCompile(`^Contract (Accepted|Complete|Failed|Abandoned)`)
)

func findGameLog(logPath, gameDir string) string {
	if logPath != "" {
		return logPath
	}
	best, bestTime := "", int64(0)
	for _, root := range channelRoots(gameDir, "") {
		p := filepath.Join(root, "Game.log")
		if st, err := os.Stat(p); err == nil && !st.IsDir() && st.ModTime().UnixNano() > bestTime {
			best, bestTime = p, st.ModTime().UnixNano()
		}
	}
	return best
}

func tidyName(s string) string {
	s = reMarkup.ReplaceAllString(s, "")
	s = strings.ReplaceAll(s, "_", " ")
	return strings.TrimRight(strings.Join(strings.Fields(s), " "), ": ")
}

// applyLogLine understands one Game.log line. quiet is true while reading
// what was already in the file at start-up.
func (l *Live) applyLogLine(line string, quiet bool) {
	if strings.Contains(line, `Added notification "`) {
		m := reNotif.FindStringSubmatch(line)
		if m == nil {
			return
		}
		text := m[1]
		title, rest, _ := strings.Cut(text, ":")
		title, rest = strings.TrimSpace(title), tidyName(rest)
		l.mu.Lock()
		defer l.mu.Unlock()
		now := time.Now()
		switch {
		case reContract.MatchString(title):
			status := strings.ToLower(strings.TrimPrefix(title, "Contract "))
			if status == "complete" && !quiet {
				l.sess.Done++
			}
			if !quiet {
				if rest == "" {
					rest = "(unnamed)"
				}
				l.addLogLocked(now, "contract", "Contract "+status+": "+rest)
			}
		case title == "Received Blueprint":
			if rest != "" {
				l.sess.Blueprint = addUnique(l.sess.Blueprint, rest, 200)
			}
			if !quiet {
				l.addLogLocked(now, "blueprint", "Blueprint received: "+rest)
			}
			l.statusSeq++
		case title == "CrimeStat Rating Increased" && !quiet:
			l.addLogLocked(now, "warn", "CrimeStat rating increased")
		}
		return
	}
	if quiet {
		return
	}
	if strings.Contains(line, "<Join PU>") {
		if m := reJoinPU.FindStringSubmatch(line); m != nil {
			l.addLog("info", "Joined shard "+m[1])
		}
		return
	}
	if strings.Contains(line, "Request>") && strings.Contains(line, "price[") {
		if m := reShopReq.FindStringSubmatch(line); m != nil {
			price, _ := strconv.ParseFloat(m[5], 64)
			qty := m[7]
			if qty == "" {
				qty = "1"
			}
			verb := "Buying"
			if m[2] == "Sell" {
				verb = "Selling"
			}
			l.addLog("money", fmt.Sprintf("%s %s x %s at %s (%s aUEC)", verb, qty, tidyName(m[6]), tidyName(m[4]), groupDigits(int64(price+0.5))))
		}
	}
}

// watchGameLog follows Game.log. It survives the file being replaced when
// the game restarts.
func watchGameLog(ctx context.Context, cfg *Config, live *Live) {
	var path string
	var f *os.File
	var rd *bufio.Reader
	var pos int64
	var partial string
	closeFile := func() {
		if f != nil {
			f.Close()
			f, rd = nil, nil
		}
	}
	defer closeFile()
	tick := time.NewTicker(700 * time.Millisecond)
	defer tick.Stop()
	lastLook := time.Time{}
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		var use bool
		var logPath, gameDir string
		cfg.view(func(c *Config) { use, logPath, gameDir = c.UseGameLog, c.LogPath, c.GameDir })
		if !use {
			closeFile()
			path = ""
			live.setLink(func(l *LinkStatus) { l.LogFound = false })
			continue
		}
		if f == nil {
			if time.Since(lastLook) < 5*time.Second {
				continue
			}
			lastLook = time.Now()
			path = findGameLog(logPath, gameDir)
			if path == "" {
				continue
			}
			nf, err := os.Open(path)
			if err != nil {
				continue
			}
			f, rd, pos, partial = nf, bufio.NewReaderSize(nf, 256<<10), 0, ""
			live.setLink(func(l *LinkStatus) { l.LogFound = true })
			// Read what is already there without announcing it.
			for {
				line, err := rd.ReadString('\n')
				pos += int64(len(line))
				if err != nil {
					partial = line
					break
				}
				live.applyLogLine(strings.TrimRight(line, "\r\n"), true)
			}
			continue
		}
		st, err := os.Stat(path)
		if err != nil || st.Size() < pos {
			closeFile() // replaced or truncated: start again
			lastLook = time.Time{}
			continue
		}
		for {
			line, err := rd.ReadString('\n')
			pos += int64(len(line))
			if err != nil {
				partial += line
				if err != io.EOF {
					closeFile()
				}
				break
			}
			live.applyLogLine(strings.TrimRight(partial+line, "\r\n"), false)
			partial = ""
		}
	}
}
