// Command buildloadout writes gamedata/loadout.json: every swappable ship
// component with the figures needed to rank it, and the component slots of
// every ship.
//
// Usage:  go run ./tools/buildloadout <scunpacked-data folder> <gamedata folder>
//
// The input is a checkout of https://github.com/StarCitizenWiki/scunpacked-data
// (only ship-items.json and ships.json are read). The patch name is copied from
// the ships.json already in the gamedata folder, so run the other builders
// first. Run it again after a game patch.
package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type obj = map[string]any

func dig(v any, path ...string) any {
	for _, p := range path {
		m, ok := v.(obj)
		if !ok {
			return nil
		}
		v = m[p]
	}
	return v
}

func num(v any, path ...string) float64 {
	f, _ := dig(v, path...).(float64)
	return f
}

func str(v any, path ...string) string {
	s, _ := dig(v, path...).(string)
	return strings.TrimSpace(s)
}

// round keeps three significant figures or so: enough to rank, small on disk.
func round(f float64) float64 {
	switch a := math.Abs(f); {
	case a == 0:
		return 0
	case a >= 100:
		return math.Round(f)
	case a >= 10:
		return math.Round(f*10) / 10
	case a >= 1:
		return math.Round(f*100) / 100
	default:
		return math.Round(f*10000) / 10000
	}
}

// kinds maps the game's item type to the short key used in the output.
var kinds = map[string]string{
	"PowerPlant": "pp", "Cooler": "cool", "Shield": "shld", "QuantumDrive": "qd", "JumpDrive": "jd",
	"WeaponGun": "gun", "Radar": "radar", "Missile": "msl", "WeaponMining": "laser",
}

func kindOf(typ string) string {
	base, _, _ := strings.Cut(typ, ".")
	return kinds[base]
}

// stats returns the figures worth ranking for one item, or nil to leave it out.
func stats(kind string, it, std obj) obj {
	o := obj{}
	put := func(k string, f float64) {
		if f != 0 {
			o[k] = round(f)
		}
	}
	switch kind {
	case "pp":
		put("pwr", num(std, "ResourceNetwork", "Generation", "Power"))
		if o["pwr"] == nil {
			return nil
		}
	case "cool":
		put("cool", num(std, "ResourceNetwork", "Generation", "Coolant"))
		put("pw", num(std, "ResourceNetwork", "Usage", "Power", "Maximum"))
		if o["cool"] == nil {
			return nil
		}
	case "shld":
		put("shp", num(std, "Shield", "MaxShieldHealth"))
		put("reg", num(std, "Shield", "MaxShieldRegen"))
		put("dd", num(std, "Shield", "DamagedDelay"))
		put("dn", num(std, "Shield", "DownedDelay"))
		put("pw", num(std, "ResourceNetwork", "Usage", "Power", "Maximum"))
		if o["shp"] == nil {
			return nil
		}
	case "qd":
		put("spd", num(std, "QuantumDrive", "StandardJump", "DriveSpeed")/1e6)
		put("spool", num(std, "QuantumDrive", "StandardJump", "SpoolUpTime"))
		put("cd", num(std, "QuantumDrive", "StandardJump", "CooldownTime"))
		put("eff", num(std, "QuantumDrive", "FuelEfficiencyGMPerSCU")/1000)
		if o["spd"] == nil {
			return nil
		}
	case "jd":
		put("tune", num(std, "JumpDrive", "TuningRate"))
		put("align", num(std, "JumpDrive", "AlignmentRate"))
		put("fuelx", num(std, "JumpDrive", "FuelUsageEfficiencyMultiplier"))
		if o["tune"] == nil {
			return nil
		}
	case "gun":
		if str(it, "subType") != "Gun" {
			return nil
		}
		dmg := dig(std, "Weapon", "Damage")
		put("dps", num(dmg, "DpsTotal"))
		put("sus", num(dmg, "Sustained"))
		put("alpha", num(dmg, "AlphaTotal"))
		put("rof", num(std, "Weapon", "RateOfFire"))
		put("rng", num(std, "Weapon", "EffectiveRange"))
		put("vel", num(std, "Ammunition", "Speed"))
		if o["dps"] == nil {
			return nil
		}
		// What the damage is made of decides which defence stops it.
		best, bestV := "", 0.0
		for _, t := range []string{"Physical", "Energy", "Distortion"} {
			if v := num(dmg, "Dps", t); v > bestV {
				best, bestV = t, v
			}
		}
		o["t"] = map[string]string{"Physical": "Ballistic", "Energy": "Energy", "Distortion": "Distortion"}[best]
		if k := str(std, "DescriptionData", "Item Type"); k != "" {
			o["k"] = regexp.MustCompile(`\s*\(x\d+\)$`).ReplaceAllString(k, "")
		}
	case "radar":
		s := dig(std, "Radar", "Sensitivity")
		put("sens", (num(s, "IR")+num(s, "EM")+num(s, "CS"))/3)
		put("aim", num(std, "Radar", "AimAssist", "DistanceMaxAssignment"))
		if o["sens"] == nil {
			return nil
		}
	case "msl":
		if sub := str(it, "subType"); sub != "Missile" && sub != "Torpedo" {
			return nil
		}
		put("dmg", num(std, "Missile", "DamageTotal"))
		put("spd", num(std, "Missile", "GCS", "LinearSpeed"))
		put("lock", num(std, "Missile", "Targeting", "LockTime"))
		put("rng", num(std, "Missile", "Targeting", "LockRangeMax"))
		if o["dmg"] == nil {
			return nil
		}
		if sig := str(std, "Missile", "Targeting", "TrackingSignalType"); sig != "" {
			o["t"] = map[string]string{"Electromagnetic": "EM", "Infrared": "IR", "CrossSection": "Cross-section"}[sig]
			if o["t"] == "" {
				o["t"] = sig
			}
		}
	default:
		return nil // mining lasers come from mining.json
	}
	put("hp", num(std, "Durability", "Health"))
	put("em", num(std, "Emission", "Em", "Maximum"))
	put("ir", num(std, "Emission", "Ir"))
	return o
}

func buildItems(src string) (map[string][]obj, []string, error) {
	var raw []obj
	if err := load(filepath.Join(src, "ship-items.json"), &raw); err != nil {
		return nil, nil, err
	}
	// Mining lasers that only fit one ship: mining.json lists them, so name them here.
	tied := []string{}
	for _, it := range raw {
		if str(it, "type") == "WeaponMining" && strings.TrimSpace(strings.ReplaceAll(str(it, "required_tags"), "miningMount", "")) != "" {
			tied = append(tied, str(it, "className"))
		}
	}
	sort.Strings(tied)
	type pick struct {
		o     obj
		class string
	}
	best := map[string]pick{}
	for _, it := range raw {
		kind := kinds[str(it, "type")]
		std, _ := it["stdItem"].(obj)
		name := str(std, "Name")
		if kind == "" || std == nil || name == "" || strings.Contains(name, "PLACEHOLDER") {
			continue
		}
		// Items tied to one ship by a tag cannot be fitted anywhere else.
		if str(it, "required_tags") != "" || kind == "laser" {
			continue
		}
		o := stats(kind, it, std)
		size := num(std, "Size")
		if o == nil || size < 1 {
			continue
		}
		o["n"], o["s"] = name, size
		if mk := str(std, "Manufacturer", "Name"); mk != "" && !strings.HasPrefix(mk, "Unknown") {
			o["mk"] = mk
		}
		if g := str(std, "DescriptionData", "Grade"); g != "" {
			o["g"] = g
		}
		if c := str(std, "DescriptionData", "Class"); c != "" {
			o["c"] = c
		}
		// Display and event copies share a name: the plainest class name wins.
		key := fmt.Sprintf("%s|%s|%v", kind, name, size)
		class := str(it, "className")
		if cur, ok := best[key]; !ok || len(class) < len(cur.class) {
			o["_k"] = kind
			best[key] = pick{o, class}
		}
	}
	out := map[string][]obj{}
	for _, p := range best {
		kind := p.o["_k"].(string)
		delete(p.o, "_k")
		out[kind] = append(out[kind], p.o)
	}
	for _, list := range out {
		sort.Slice(list, func(i, j int) bool {
			if a, b := list[i]["s"].(float64), list[j]["s"].(float64); a != b {
				return a < b
			}
			return list[i]["n"].(string) < list[j]["n"].(string)
		})
	}
	return out, tied, nil
}

var reSpace = regexp.MustCompile(`\s+`)
var reAtlsCopy = regexp.MustCompile(`^ATLS .*(Color|Line)$`)

// slots walks a ship's loadout and counts every slot the player can refit.
func slots(loadout any, count map[[2]any]map[string]int) {
	list, _ := loadout.([]any)
	for _, e := range list {
		p, _ := e.(obj)
		if p == nil {
			continue
		}
		typ := str(p, "Type")
		if typ == "" {
			if ct, _ := p["CompatibleTypes"].([]any); len(ct) == 1 {
				typ = str(ct[0], "Type")
			}
		}
		if kind := kindOf(typ); kind != "" && p["Editable"] == true && num(p, "MaxSize") >= 1 {
			if sub := strings.TrimPrefix(str(p, "Type"), "Missile."); kind != "msl" || sub == "Missile" || sub == "Torpedo" || str(p, "Type") == "" {
				key := [2]any{kind, num(p, "MaxSize")}
				if count[key] == nil {
					count[key] = map[string]int{}
				}
				count[key][str(p, "Name")]++
			}
		}
		slots(p["Loadout"], count)
	}
}

func buildShips(src string) (map[string][][]any, error) {
	var raw []obj
	if err := load(filepath.Join(src, "ships.json"), &raw); err != nil {
		return nil, err
	}
	best := map[string]obj{}
	for _, v := range raw {
		name := reSpace.ReplaceAllString(str(v, "Name"), " ")
		if name == "" || name == "Power Suit" || strings.Contains(name, "PLACEHOLDER") || strings.Contains(name, "UNINIT") || reAtlsCopy.MatchString(name) {
			continue
		}
		if cur, ok := best[name]; !ok || len(str(v, "ClassName")) < len(str(cur, "ClassName")) {
			best[name] = v
		}
	}
	order := []string{"pp", "cool", "shld", "qd", "jd", "radar", "gun", "msl", "laser"}
	rank := map[string]int{}
	for i, k := range order {
		rank[k] = i
	}
	out := map[string][][]any{}
	for name, v := range best {
		count := map[[2]any]map[string]int{}
		slots(v["Loadout"], count)
		rows := [][]any{}
		for key, names := range count {
			total, stock, top := 0, "", 0
			for n, c := range names {
				total += c
				if n != "" && (c > top || (c == top && n < stock)) {
					stock, top = n, c
				}
			}
			rows = append(rows, []any{key[0], key[1], total, stock})
		}
		if len(rows) == 0 {
			continue
		}
		sort.Slice(rows, func(i, j int) bool {
			if a, b := rank[rows[i][0].(string)], rank[rows[j][0].(string)]; a != b {
				return a < b
			}
			return rows[i][1].(float64) > rows[j][1].(float64)
		})
		out[name] = rows
	}
	return out, nil
}

func load(path string, v any) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, v)
}

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: buildloadout <scunpacked-data folder> <gamedata folder>")
		os.Exit(2)
	}
	src, dst := os.Args[1], os.Args[2]
	var ships struct {
		Meta obj `json:"meta"`
	}
	if err := load(filepath.Join(dst, "ships.json"), &ships); err != nil || ships.Meta == nil {
		fmt.Fprintln(os.Stderr, "could not read the patch name from ships.json in the gamedata folder:", err)
		os.Exit(1)
	}
	items, tied, err := buildItems(src)
	if err == nil {
		var sh map[string][][]any
		if sh, err = buildShips(src); err == nil {
			var raw []byte
			if raw, err = json.Marshal(obj{"meta": ships.Meta, "items": items, "ships": sh, "tied": tied}); err == nil {
				err = os.WriteFile(filepath.Join(dst, "loadout.json"), raw, 0o644)
				n := 0
				for _, l := range items {
					n += len(l)
				}
				fmt.Printf("loadout.json: %d components, %d ships, %d KB\n", n, len(sh), len(raw)/1024)
			}
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
