package main

// Shop stock and prices: which shop sells a ship or a ship component, and for
// how much. The game does not report this and its data files no longer hold
// it, so it comes from UEX (uexcorp.space), a price list kept up by players.
// Nothing is fetched until the player asks for it from the app; the request
// carries no information about the player or the game. The answer is boiled
// down to what the app shows and kept in the data folder as shops.json.

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	uexBase     = "https://api.uexcorp.space/2.0/"
	shopsMaxLen = 32 << 20 // the largest answer read from UEX
)

var shopsMu sync.Mutex

// shopsDoc is what the app gets.
//
//	places: terminal id -> [shop, where it is, star system]
//	items and ships: lower-case name -> [[terminal id, price in aUEC], ...], cheapest first
type shopsDoc struct {
	V      int                     `json:"v"`
	Have   bool                    `json:"have"`
	At     int64                   `json:"at"` // when it was fetched, Unix milliseconds
	Source string                  `json:"source"`
	Places map[string][3]string    `json:"places"`
	Items  map[string][][2]float64 `json:"items"`
	Ships  map[string][][2]float64 `json:"ships"`
}

type uexPrice struct {
	Item     string  `json:"item_name"`
	Vehicle  string  `json:"vehicle_name"`
	Terminal int     `json:"id_terminal"`
	Buy      float64 `json:"price_buy"`
}

type uexTerminal struct {
	ID      int    `json:"id"`
	Name    string `json:"name"`
	System  string `json:"star_system_name"`
	Planet  string `json:"planet_name"`
	Moon    string `json:"moon_name"`
	Station string `json:"space_station_name"`
	Outpost string `json:"outpost_name"`
	City    string `json:"city_name"`
}

func shopName(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), " ")) }

// wantedItems lists the component names the app can show, so the saved file
// holds those and not every helmet and hot dog UEX knows a price for.
func (a *App) wantedItems() map[string]bool {
	want := map[string]bool{}
	read := func(name string, v any) bool {
		var raw []byte
		var err error
		if a.webDir != "" {
			raw, err = os.ReadFile(filepath.Join(a.webDir, "..", "gamedata", name+".json"))
		} else {
			raw, err = gamedataFS.ReadFile("gamedata/" + name + ".json")
		}
		return err == nil && json.Unmarshal(raw, v) == nil
	}
	var lo struct {
		Items map[string][]struct {
			N string `json:"n"`
		} `json:"items"`
	}
	if read("loadout", &lo) {
		for _, list := range lo.Items {
			for _, it := range list {
				want[shopName(it.N)] = true
			}
		}
	}
	var mn struct {
		Lasers []struct {
			Name string `json:"name"`
		} `json:"lasers"`
	}
	if read("mining", &mn) {
		for _, l := range mn.Lasers {
			want[shopName(l.Name)] = true
		}
	}
	return want
}

// buildShops boils the three UEX answers down to a shopsDoc. want limits the
// items kept; nil keeps them all.
func buildShops(items, vehicles []uexPrice, terminals []uexTerminal, want map[string]bool, now time.Time) shopsDoc {
	doc := shopsDoc{V: 1, Have: true, At: now.UnixMilli(), Source: "UEX (uexcorp.space)",
		Places: map[string][3]string{}, Items: map[string][][2]float64{}, Ships: map[string][][2]float64{}}
	used := map[int]bool{}
	add := func(into map[string][][2]float64, name string, p uexPrice) {
		key := shopName(name)
		if key == "" || p.Buy <= 0 || p.Terminal <= 0 {
			return
		}
		for _, have := range into[key] {
			if int(have[0]) == p.Terminal {
				return
			}
		}
		// Kept cheapest first.
		list := append(into[key], [2]float64{float64(p.Terminal), p.Buy})
		for i := len(list) - 1; i > 0 && list[i][1] < list[i-1][1]; i-- {
			list[i], list[i-1] = list[i-1], list[i]
		}
		into[key] = list
		used[p.Terminal] = true
	}
	for _, p := range items {
		if want == nil || want[shopName(p.Item)] {
			add(doc.Items, p.Item, p)
		}
	}
	for _, p := range vehicles {
		add(doc.Ships, p.Vehicle, p)
	}
	for _, t := range terminals {
		if !used[t.ID] {
			continue
		}
		// The most local name there is, then the body it sits on or orbits.
		where := firstOf(t.City, t.Station, t.Outpost)
		body := firstOf(t.Moon, t.Planet)
		if where == "" {
			where = body
		} else if body != "" && !strings.Contains(where, body) {
			where += ", " + body
		}
		doc.Places[fmt.Sprint(t.ID)] = [3]string{t.Name, where, t.System}
	}
	return doc
}

func firstOf(list ...string) string {
	for _, s := range list {
		if s = strings.TrimSpace(s); s != "" {
			return s
		}
	}
	return ""
}

func uexGet(client *http.Client, resource string, into any) error {
	req, err := http.NewRequest(http.MethodGet, uexBase+resource, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "VerseCompanion/"+version)
	res, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("could not reach UEX: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("UEX answered %s", res.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, shopsMaxLen))
	if err != nil {
		return fmt.Errorf("could not read the answer from UEX: %w", err)
	}
	var env struct {
		Status string          `json:"status"`
		Data   json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil || env.Status != "ok" {
		return fmt.Errorf("UEX sent an answer this version cannot read (%s)", firstOf(env.Status, "not JSON"))
	}
	return json.Unmarshal(env.Data, into)
}

func (a *App) shopsPath() string { return filepath.Join(a.dataDir, "shops.json") }

// GET /api/shops: the saved list, or {"have": false} before the first fetch.
func (a *App) handleShopsGet(w http.ResponseWriter, r *http.Request) {
	shopsMu.Lock()
	raw, err := os.ReadFile(a.shopsPath())
	shopsMu.Unlock()
	if err != nil {
		writeJSON(w, http.StatusOK, shopsDoc{V: 1})
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(raw)
}

// POST /api/shops/refresh: fetch the list from UEX now and save it.
func (a *App) handleShopsRefresh(w http.ResponseWriter, r *http.Request) {
	shopsMu.Lock()
	defer shopsMu.Unlock()
	client := &http.Client{Timeout: 60 * time.Second}
	var items, vehicles []uexPrice
	var terminals []uexTerminal
	for _, step := range []struct {
		resource string
		into     any
	}{{"items_prices_all", &items}, {"vehicles_purchases_prices_all", &vehicles}, {"terminals", &terminals}} {
		if err := uexGet(client, step.resource, step.into); err != nil {
			fail(w, http.StatusBadGateway, "Shop prices: "+err.Error())
			return
		}
	}
	doc := buildShops(items, vehicles, terminals, a.wantedItems(), time.Now())
	if len(doc.Items) == 0 && len(doc.Ships) == 0 {
		fail(w, http.StatusBadGateway, "Shop prices: UEX sent an empty list.")
		return
	}
	raw, err := json.Marshal(doc)
	if err == nil {
		if err = os.MkdirAll(a.dataDir, 0o700); err == nil {
			err = os.WriteFile(a.shopsPath(), raw, 0o600)
		}
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "Could not save the shop prices: "+err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(raw)
}
