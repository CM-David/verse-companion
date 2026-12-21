package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// Store keeps small JSON documents (button pads, mining targets, timers,
// the logbook…) in a "data" folder next to the program, so every paired
// device sees the same things.
type Store struct {
	dir string
	mu  sync.Mutex
}

type storedDoc struct {
	Rev     int64           `json:"rev"`
	Updated int64           `json:"updated"`
	Value   json.RawMessage `json:"value"`
}

var reDataKey = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,39}$`)

var errConflict = errors.New("someone else changed this first")

func newStore(dir string) *Store { return &Store{dir: dir} }

func (s *Store) path(key string) string { return filepath.Join(s.dir, key+".json") }

func (s *Store) getLocked(key string) storedDoc {
	var d storedDoc
	b, err := os.ReadFile(s.path(key))
	if err != nil || json.Unmarshal(b, &d) != nil || d.Value == nil {
		return storedDoc{Value: json.RawMessage("null")}
	}
	return d
}

func (s *Store) Get(key string) storedDoc {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getLocked(key)
}

// Put saves a document. With baseRev >= 0 it only saves when the stored
// revision still matches, so two tablets cannot silently overwrite each other.
func (s *Store) Put(key string, value json.RawMessage, baseRev int64) (storedDoc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.getLocked(key)
	if baseRev >= 0 && cur.Rev != baseRev {
		return cur, errConflict
	}
	d := storedDoc{Rev: cur.Rev + 1, Updated: time.Now().UnixMilli(), Value: value}
	b, err := json.Marshal(d)
	if err != nil {
		return cur, err
	}
	if err := writeFileAtomic(s.path(key), b, 0o600); err != nil {
		return cur, err
	}
	return d, nil
}

// Update reads, changes and saves a document in one step.
func (s *Store) Update(key string, fn func(old json.RawMessage) (json.RawMessage, error)) (storedDoc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.getLocked(key)
	v, err := fn(cur.Value)
	if err != nil {
		return cur, err
	}
	d := storedDoc{Rev: cur.Rev + 1, Updated: time.Now().UnixMilli(), Value: v}
	b, err := json.Marshal(d)
	if err != nil {
		return cur, err
	}
	return d, writeFileAtomic(s.path(key), b, 0o600)
}
