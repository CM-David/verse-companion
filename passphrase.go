package main

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
)

// The game keeps the telemetry passphrase in the player's own profile file.
// The helper only reads it; it never changes game files.

var (
	reAttrPass  = regexp.MustCompile(`(?i)<Attr\s+name="GameTelemetryPassphrase"\s+value="([^"]*)"`)
	reCfgPass   = regexp.MustCompile(`(?im)^\s*server\.game\.telemetry\.passphrase\s*=\s*(.+?)\s*$`)
	reCfgPort   = regexp.MustCompile(`(?im)^\s*grpc\.client\.server\.port\s*=\s*(\d{2,5})\s*$`)
	reLauncher  = regexp.MustCompile(`(?i)([a-z]:\\[^"'<>|\r\n]*?StarCitizen)\\(LIVE|PTU|EPTU|HOTFIX|TECH-PREVIEW)`)
	channelDirs = []string{"LIVE", "PTU", "EPTU", "HOTFIX", "TECH-PREVIEW"}
)

type passCandidate struct {
	Pass    string
	From    string // human description of where it was found
	Port    string // port override from user.cfg, if any
	modTime int64
}

type discovery struct {
	Candidates []passCandidate
	Checked    []string // folders looked at, for the diagnostics page
	Found      []string // channel folders that exist
}

func cleanPass(s string) string {
	s = strings.TrimSpace(s)
	s = strings.Trim(s, `"'`)
	if len(s) == 0 || len(s) > 128 {
		return ""
	}
	for _, c := range s {
		if c < 0x20 || c > 0x7e {
			return ""
		}
	}
	return s
}

// systemGameDirs lists the places on this PC where the game is usually
// installed. It is a variable so the tests can leave the real PC out.
var systemGameDirs = defaultGameDirs

func defaultGameDirs() []string {
	if runtime.GOOS != "windows" {
		return nil
	}
	var dirs []string
	for _, drive := range "CDEFGH" {
		d := string(drive) + `:\`
		dirs = append(dirs,
			d+`Program Files\Roberts Space Industries\StarCitizen`,
			d+`Roberts Space Industries\StarCitizen`,
			d+`Games\Roberts Space Industries\StarCitizen`,
			d+`Games\StarCitizen`,
			d+`StarCitizen`)
	}
	if appdata := os.Getenv("APPDATA"); appdata != "" {
		if b, err := os.ReadFile(filepath.Join(appdata, "rsilauncher", "logs", "log.log")); err == nil {
			if len(b) > 4<<20 {
				b = b[len(b)-4<<20:]
			}
			for _, m := range reLauncher.FindAllStringSubmatch(string(b), -1) {
				dirs = append(dirs, m[1])
			}
		}
	}
	return dirs
}

// channelRoots lists folders that may hold a game channel (…\StarCitizen\LIVE).
func channelRoots(gameDir, logPath string) []string {
	var bases []string
	add := func(p string) {
		if p != "" {
			bases = append(bases, p)
		}
	}
	add(gameDir)
	if logPath != "" {
		add(filepath.Dir(logPath))
	}
	for _, p := range systemGameDirs() {
		add(p)
	}
	seen := map[string]bool{}
	var roots []string
	push := func(p string) {
		key := strings.ToLower(filepath.Clean(p))
		if !seen[key] {
			seen[key] = true
			roots = append(roots, filepath.Clean(p))
		}
	}
	for _, b := range bases {
		if isDir(filepath.Join(b, "USER")) || isDir(filepath.Join(b, "user")) || fileExists(filepath.Join(b, "Game.log")) {
			push(b) // already a channel folder
			continue
		}
		for _, ch := range channelDirs {
			push(filepath.Join(b, ch))
		}
	}
	return roots
}

func isDir(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// findFold finds a child of dir by name, ignoring upper and lower case.
func findFold(dir, name string) string {
	p := filepath.Join(dir, name)
	if _, err := os.Stat(p); err == nil {
		return p
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	for _, e := range entries {
		if strings.EqualFold(e.Name(), name) {
			return filepath.Join(dir, e.Name())
		}
	}
	return ""
}

func listDirs(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		if e.IsDir() {
			out = append(out, filepath.Join(dir, e.Name()))
		}
	}
	return out
}

func discoverPassphrases(gameDir, logPath string) discovery {
	var d discovery
	for _, root := range channelRoots(gameDir, logPath) {
		d.Checked = append(d.Checked, root)
		if !isDir(root) {
			continue
		}
		d.Found = append(d.Found, root)
		channel := filepath.Base(root)
		port := ""
		if cfg := findFold(root, "user.cfg"); cfg != "" {
			if b, err := os.ReadFile(cfg); err == nil && len(b) < 1<<20 {
				if m := reCfgPort.FindSubmatch(b); m != nil {
					port = string(m[1])
				}
				if m := reCfgPass.FindSubmatch(b); m != nil {
					if p := cleanPass(string(m[1])); p != "" {
						st, _ := os.Stat(cfg)
						c := passCandidate{Pass: p, From: channel + " user.cfg", Port: port}
						if st != nil {
							c.modTime = st.ModTime().UnixNano()
						}
						d.Candidates = append(d.Candidates, c)
					}
				}
			}
		}
		user := findFold(root, "USER")
		if user == "" {
			continue
		}
		client := findFold(user, "Client")
		if client == "" {
			continue
		}
		for _, inst := range listDirs(client) {
			profiles := findFold(inst, "Profiles")
			if profiles == "" {
				continue
			}
			for _, prof := range listDirs(profiles) {
				attr := findFold(prof, "attributes.xml")
				if attr == "" {
					continue
				}
				st, err := os.Stat(attr)
				if err != nil || st.Size() > 8<<20 {
					continue
				}
				b, err := os.ReadFile(attr)
				if err != nil {
					continue
				}
				if m := reAttrPass.FindSubmatch(b); m != nil {
					if p := cleanPass(string(m[1])); p != "" {
						d.Candidates = append(d.Candidates, passCandidate{Pass: p, From: channel + " game profile", Port: port, modTime: st.ModTime().UnixNano()})
					}
				}
			}
		}
	}
	sort.SliceStable(d.Candidates, func(i, j int) bool { return d.Candidates[i].modTime > d.Candidates[j].modTime })
	// Drop duplicates, keeping the newest.
	seen := map[string]bool{}
	out := d.Candidates[:0]
	for _, c := range d.Candidates {
		if !seen[c.Pass] {
			seen[c.Pass] = true
			out = append(out, c)
		}
	}
	d.Candidates = out
	return d
}
