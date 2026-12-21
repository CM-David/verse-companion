#!/usr/bin/env python3
"""Builds gamedata/ships.json and gamedata/places.json from a checkout of
StarCitizenWiki/scunpacked-data.

    python3 -I tools/build_extra.py <scunpacked-data dir> gamedata

Only plain facts are taken (names, numbers, positions). No descriptions, no
images. Run it again after a game patch to refresh the files.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

src = Path(sys.argv[1])
out = Path(sys.argv[2])


def load(name):
    with open(src / name, encoding="utf-8") as f:
        return json.load(f)


def meta():
    patch, date = "", ""
    try:
        log = subprocess.run(["git", "-C", str(src), "log", "-1", "--format=%s|%cs"], capture_output=True, text=True, timeout=20).stdout.strip()
        patch, date = log.split("|", 1)
    except Exception:
        pass
    return {"patch": patch, "date": date, "source": "StarCitizenWiki/scunpacked-data"}


def r(v, digits=0):
    if v is None:
        return None
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    if digits == 0:
        return int(round(v))
    return round(v, digits)


def dig(o, *path):
    for p in path:
        if not isinstance(o, dict):
            return None
        o = o.get(p)
    return o


# ---- ships -----------------------------------------------------------------
SPECIAL = ("Wikelo", "Teach's", "Alliance", "PYAM", "Snowblind", "Dunestalker", "Fortuna", "Akuma", "Emerald",
           "Best In Show", "Citizencon", "Pirate", "Executive Edition", "Collector", " Rad", "Shubin", "Valakkar")


def build_ships():
    ships = load("ships.json")
    best = {}
    for v in ships:
        name = re.sub(r"\s+", " ", (v.get("Name") or "").strip())
        if not name or name == "Power Suit" or "PLACEHOLDER" in name or "UNINIT" in name:
            continue
        if re.match(r"^ATLS .*(Color|Line)$", name):
            continue
        v["_name"] = name
        cur = best.get(name)
        # Several entries can share one name (display or event copies). The
        # plainest class name is the one players own.
        if cur is None or len(v.get("ClassName", "")) < len(cur.get("ClassName", "")):
            best[name] = v
    rows = []
    for name, v in best.items():
        kind = "ship" if v.get("IsSpaceship") else ("suit" if v.get("IsPowerSuit") else ("gravlev" if v.get("IsGravlev") else "ground"))
        ifcs = dig(v, "FlightCharacteristics", "IFCS") or {}
        qt = v.get("QuantumTravel") if isinstance(v.get("QuantumTravel"), dict) else {}
        ins = v.get("Insurance") or {}
        wp = v.get("Weaponry") or {}
        fixed = dig(wp, "FixedWeapons", "Weapons") or []
        guns = {}
        for w in fixed:
            n = (w.get("Name") or "").strip()
            if n and "PLACEHOLDER" not in n:
                guns[n] = guns.get(n, 0) + 1
        mining = [p.get("ClassName") for p in (dig(v, "Systems", "Mining", "Ports") or []) if p.get("Type") == "WeaponMining" and p.get("ClassName")]
        salvage = len([p for p in (dig(v, "Systems", "Salvage", "Ports") or []) if "Salvage" in (p.get("Type") or "")])
        row = {
            "n": name,
            "mk": dig(v, "Manufacturer", "Name") or "",
            "career": v.get("Career") or "",
            "role": v.get("Role") or "",
            "kind": kind,
            "size": v.get("Size") or 0,
            "dim": [r(v.get("Length"), 1), r(v.get("Width"), 1), r(v.get("Height"), 1)],
            "crew": v.get("Crew") or 0,
            "seats": v.get("Seats") or 0,
            "cargo": r(v.get("Cargo"), 0) or 0,
            "stow": r(v.get("Stowage"), 1) or 0,
            "mass": r(v.get("MassTotal") or v.get("Mass"), 0) or 0,
            "hp": r(v.get("Health"), 0) or 0,
            "shield": r(v.get("ShieldHp"), 0) or 0,
        }
        if ifcs:
            row.update({"scm": r(ifcs.get("ScmSpeed")), "boost": r(ifcs.get("BoostSpeedForward")), "max": r(ifcs.get("MaxSpeed")),
                        "pyr": [r(ifcs.get("Pitch")), r(ifcs.get("Yaw")), r(ifcs.get("Roll"))]})
        ground = dig(v, "Physics", "MaxVelGround")
        if ground and kind != "ship":
            row["gnd"] = r(ground)
        h2 = dig(v, "Propulsion", "FuelCapacity")
        if h2:
            row["h2"] = r(h2)
        if qt.get("Speed"):
            row["qt"] = {"speed": r(qt.get("Speed")), "range": r(qt.get("Range")), "fuel": r(qt.get("FuelCapacity")), "spool": r(qt.get("SpoolTime"), 1)}
        if wp.get("PilotDps"):
            row["dps"] = r(wp.get("PilotDps"))
        if wp.get("TurretDps"):
            row["tdps"] = r(wp.get("TurretDps"))
        if guns:
            row["guns"] = [[n, c] for n, c in sorted(guns.items(), key=lambda kv: -kv[1])][:6]
        missiles = dig(wp, "Missiles", "Count")
        if missiles:
            row["msl"] = missiles
        turrets = len(v.get("MannedTurrets") or [])
        if turrets:
            row["tur"] = turrets
        if mining:
            row["mine"] = mining
        if salvage:
            row["salv"] = salvage
        if ins.get("StandardClaimTime"):
            row["claim"] = [r(ins.get("StandardClaimTime"), 1), r(ins.get("ExpeditedClaimTime"), 1), r(ins.get("ExpeditedCost"))]
        if any(s in name for s in SPECIAL):
            row["sp"] = 1
        rows.append({k: v2 for k, v2 in row.items() if v2 not in (None, "", [])})
    rows.sort(key=lambda x: x["n"].lower())
    return {"ships": rows, "meta": meta()}


# ---- places ----------------------------------------------------------------
KIND = {
    "Star": "star", "Planet": "planet", "Moon": "moon", "LandingZone": "city", "Manmade": "station",
    "Manmade_VisibleOnInteraction": "station", "Outpost": "outpost", "Outpost_InvalidQT": "outpost",
    "Asteroid_ValidQT": "asteroids", "Asteroid": "asteroids", "JumpPoint": "jump", "PointOfInterest": "poi",
    "Anomaly": "poi", "NavPoint": "poi",
}
SYSTEM_NAMES = {"stanton": "Stanton", "pyro": "Pyro", "nyx": "Nyx"}


def build_places():
    data = load("starmap_positions.json")
    ents = data["entities"]
    by = {e["uuid"]: e for e in ents}

    def bad(name):
        if not name or "UNINIT" in name or "PLACEHOLDER" in name:
            return True
        if re.match(r"^(Pyro|Stanton|Nyx)\d+ ", name):  # internal names without a proper label
            return True
        if re.search(r"\b(Encounter Region|M I S S I O N)\b", name):
            return True
        return False

    keep = []
    for e in ents:
        kind = KIND.get(e.get("type"))
        name = re.sub(r"\s+", " ", (e.get("name") or "").strip())
        if not kind or bad(name):
            continue
        is_body = kind in ("star", "planet", "moon")
        if e.get("hidden") and not is_body:
            continue
        if kind in ("asteroids", "poi") and not e.get("qt_valid"):
            continue
        e["_name"], e["_kind"] = name, kind
        keep.append(e)
    index = {e["uuid"]: i for i, e in enumerate(keep)}

    def parent_index(e):
        cur = by.get(e.get("parent_uuid"))
        hops = 0
        while cur is not None and hops < 8:
            if cur["uuid"] in index:
                return index[cur["uuid"]]
            cur = by.get(cur.get("parent_uuid"))
            hops += 1
        return -1

    systems = sorted({e["system"] for e in keep}, key=lambda s: ["stanton", "pyro", "nyx"].index(s) if s in ("stanton", "pyro", "nyx") else 9)
    places = []
    for e in keep:
        places.append({
            "n": e["_name"], "k": e["_kind"], "s": systems.index(e["system"]), "p": parent_index(e),
            "q": 1 if e.get("qt_valid") else 0,
            # kilometres, whole numbers: plenty for trip estimates
            "x": r(e["x"] / 1000), "y": r(e["y"] / 1000), "z": r(e["z"] / 1000),
        })
    # Jump points are hidden entries; what players fly to is the gateway
    # station next to each one, so link the nearest gateway on both sides.
    def gateway_near(uuid):
        e = by.get(uuid)
        if e is None:
            return None
        best_i, best_d = None, None
        for i, k in enumerate(keep):
            if k["system"] != e["system"] or not k["_name"].endswith("Gateway"):
                continue
            d = (k["x"] - e["x"]) ** 2 + (k["y"] - e["y"]) ** 2 + (k["z"] - e["z"]) ** 2
            if best_d is None or d < best_d:
                best_i, best_d = i, d
        return best_i

    jumps = []
    for c in data.get("connections", []):
        a, b = gateway_near(c["entry_uuid"]), gateway_near(c["exit_uuid"])
        if a is not None and b is not None:
            jumps.append({"a": a, "b": b})
    return {"systems": [SYSTEM_NAMES.get(s, s.title()) for s in systems], "places": places, "jumps": jumps, "meta": meta()}


def write(name, obj):
    path = out / name
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    print(name, path.stat().st_size, "bytes")


ships = build_ships()
write("ships.json", ships)
print("  ships:", len(ships["ships"]), "| with quantum drive:", sum(1 for s in ships["ships"] if "qt" in s), "| special editions:", sum(1 for s in ships["ships"] if s.get("sp")))
places = build_places()
write("places.json", places)
kinds = {}
for p in places["places"]:
    kinds[p["k"]] = kinds.get(p["k"], 0) + 1
print("  places:", len(places["places"]), kinds, "| jumps:", len(places["jumps"]))
