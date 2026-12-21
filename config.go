package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"os"
	"path/filepath"
	"sync"
)

// Config is everything the helper remembers between runs. It is stored as
// config.json next to the program.
type Config struct {
	mu   sync.Mutex
	path string

	Port   int      `json:"port"`
	PIN    string   `json:"pin"`
	Tokens []string `json:"tokens"`

	// Game link
	Passphrase    string `json:"passphrase"`    // optional: normally read from the game profile
	GameDir       string `json:"gameDir"`       // optional: folder that holds LIVE / PTU
	TelemetryAddr string `json:"telemetryAddr"` // optional: default 127.0.0.1:2942
	PushHz        int    `json:"pushHz"`        // how often tablets get fresh data

	// Optional extras
	UseGameLog       bool   `json:"useGameLog"`
	LogPath          string `json:"logPath"`
	AllowKeys        bool   `json:"allowKeys"`
	RequireGameFocus bool   `json:"requireGameFocus"`
	AutoRead         bool   `json:"autoRead"`                 // read the mining scan off the game's picture (Windows)
	AutoReadWindow   string `json:"autoReadWindow,omitempty"` // developer option: another window title to read

	// Social hub
	HubURL         string                `json:"hubUrl"`                   // empty = the hub built into this helper
	HubHost        bool                  `json:"hubHost"`                  // let other helpers reach this hub
	HubPort        int                   `json:"hubPort"`                  // port for the shared hub
	HubAccounts    map[string]hubAccount `json:"hubAccounts,omitempty"`    // this player's account on each hub ("local" = built-in)
	HubAccepts     bool                  `json:"hubAccepts"`               // the player has read what the hub shares
	HubCert        string                `json:"hubCert,omitempty"`        // optional: certificate file, to serve the shared hub over HTTPS
	HubKey         string                `json:"hubKey,omitempty"`         // optional: its private key file
	HubTrustProxy  bool                  `json:"hubTrustProxy,omitempty"`  // the shared hub sits behind one proxy that sets X-Forwarded-For
	HubAdminHandle string                `json:"hubAdminHandle,omitempty"` // "-hub" mode: the account with this handle runs the hub
}

func defaultConfig() *Config {
	return &Config{
		Port:             8765,
		PIN:              randomPIN(),
		PushHz:           10,
		UseGameLog:       true,
		RequireGameFocus: true,
		HubPort:          8766,
	}
}

func loadConfig(path string) (*Config, bool, error) {
	c := defaultConfig()
	c.path = path
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return c, true, c.save()
	}
	if err != nil {
		return nil, false, err
	}
	if err := json.Unmarshal(b, c); err != nil {
		return nil, false, err
	}
	if c.Port == 0 {
		c.Port = 8765
	}
	if c.PIN == "" {
		c.PIN = randomPIN()
	}
	if c.PushHz < 1 || c.PushHz > 20 {
		c.PushHz = 10
	}
	if c.HubPort == 0 {
		c.HubPort = 8766
	}
	return c, false, c.save()
}

// save writes the config. Callers must not hold c.mu.
func (c *Config) save() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.saveLocked()
}

func (c *Config) saveLocked() error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(c.path, b, 0o600)
}

// edit changes the config under its lock and saves it.
func (c *Config) edit(fn func(*Config)) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	fn(c)
	return c.saveLocked()
}

// view reads the config under its lock.
func (c *Config) view(fn func(*Config)) {
	c.mu.Lock()
	defer c.mu.Unlock()
	fn(c)
}

func (c *Config) addToken(t string) error {
	return c.edit(func(c *Config) {
		c.Tokens = append(c.Tokens, t)
		if len(c.Tokens) > 20 {
			c.Tokens = c.Tokens[len(c.Tokens)-20:]
		}
	})
}

func (c *Config) removeToken(t string) error {
	return c.edit(func(c *Config) {
		out := c.Tokens[:0]
		for _, x := range c.Tokens {
			if x != t {
				out = append(out, x)
			}
		}
		c.Tokens = out
	})
}

func (c *Config) hasToken(t string) bool {
	if t == "" {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, x := range c.Tokens {
		if x == t {
			return true
		}
	}
	return false
}

func randomPIN() string {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "482916"
	}
	s := n.String()
	for len(s) < 6 {
		s = "0" + s
	}
	return s
}

func randomToken() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, mode); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
