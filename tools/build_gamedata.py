#!/usr/bin/env python3
"""Build the compact game-data files that Verse Companion ships with.

Usage:  python3 -I tools/build_gamedata.py <scunpacked-data folder> <output folder>

The input is a checkout of https://github.com/StarCitizenWiki/scunpacked-data
(game data extracted from the Star Citizen client by the community wiki).
The output is two small JSON files, mining.json and blueprints.json.
Run it again after a game patch to refresh the numbers.
"""
import glob
import json
import os
import re
import subprocess
import sys


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def r3(x):
    return round(x, 3) if isinstance(x, float) else x


def patch_name(src):
    try:
        out = subprocess.run(["git", "-C", src, "log", "-1", "--format=%s|%ad", "--date=short"],
                             capture_output=True, text=True, timeout=20).stdout.strip()
        if out:
            subject, date = out.rsplit("|", 1)
            return subject.strip(), date.strip()
    except Exception:
        pass
    return "unknown", ""


MOD_KEYS = {
    "Resistance": "res", "Instability": "inst", "OptimalChargeWindow": "win",
    "OptimalChargeRate": "rate", "AllChargeRates": "all", "InertMaterials": "inert",
    "OverchargeRate": "over", "ShatterDamage": "shatter", "DamageMultiplier": "pow",
    "ClusterFactor": "cluster", "ExtractionEfficiency": "extract",
}


def mods(d):
    out = {}
    for k, v in (d or {}).items():
        if k in MOD_KEYS and isinstance(v, (int, float)):
            if k == "DamageMultiplier" and v == 1:
                continue
            if k != "DamageMultiplier" and v == 0:
                continue
            out[MOD_KEYS[k]] = r3(float(v))
    return out


def clean_desc(d):
    return {k: v for k, v in (d or {}).items() if k not in ("Manufacturer", "Item Type")}


def ore_name(n):
    n = re.sub(r"\s*\((Raw|Ore|R)\)\s*$", "", n or "").strip()
    return re.sub(r"^Raw\s+", "", n)


def build_mining(src):
    resources = load(os.path.join(src, "resources", "resources.json"))
    commodities = load(os.path.join(src, "resources", "commodities.json"))
    locations = load(os.path.join(src, "resources", "locations.json"))
    ship_items = load(os.path.join(src, "ship-items.json"))
    items = load(os.path.join(src, "items.json"))

    by_uuid = {r["UUID"]: r for r in resources}
    com_by_uuid = {c["UUID"]: c for c in commodities}

    # Which deposits actually spawn somewhere, and how often.
    places = []
    spawn = {}  # resource uuid -> list of (place index, share)
    for prov in locations:
        groups = prov.get("Groups") or []
        gsum = sum(g.get("GroupProbability") or 0 for g in groups) or 1
        share = {}
        for g in groups:
            deps = g.get("Deposits") or []
            dsum = sum(d.get("RelativeProbability") or 0 for d in deps) or 1
            for d in deps:
                u = d.get("ResourceUUID")
                if u in by_uuid:
                    share[u] = share.get(u, 0) + (g.get("GroupProbability") or 0) / gsum * (d.get("RelativeProbability") or 0) / dsum
        if not share:
            continue
        locs = [l for l in (prov.get("Locations") or []) if l.get("Name")]
        if not locs:
            continue
        for l in locs:
            idx = len(places)
            places.append({"sys": l.get("System") or "", "name": l.get("Name"), "type": l.get("Type") or "",
                           "d": sorted(([u, round(s, 4)] for u, s in share.items()), key=lambda x: -x[1])})
            for u, s in share.items():
                spawn.setdefault(u, []).append((idx, s))

    def env_of(key):
        k = key.lower()
        if "_fps" in k or k.endswith("rockfps") or "fps_" in k:
            return "hand"
        if "groundvehicle" in k:
            return "vehicle"
        if "_asteroid" in k or k.startswith("asteroid"):
            return "asteroid"
        if "_surface" in k:
            return "surface"
        return "surface"

    rocks, rock_index = [], {}
    for r in resources:
        if r.get("Kind") != "mineable" or r["UUID"] not in spawn:
            continue
        comp = r.get("Composition") or {}
        parts = []
        for p in comp.get("Parts") or []:
            q = p.get("QualityRange") or {}
            parts.append({"ore": ore_name(p.get("Name")), "min": r3(p.get("MinPercentage")), "max": r3(p.get("MaxPercentage")),
                          "p": r3(p.get("Probability")), "q": [q.get("EffectiveMin"), q.get("EffectiveMax")]})
        gp = r.get("GlobalParams") or {}
        rock_index[r["UUID"]] = len(rocks)
        rocks.append({"key": r["Key"], "name": ore_name(comp.get("DepositName") or r.get("Name")), "env": env_of(r["Key"]),
                      "tier": r.get("Tier") or "", "sig": r.get("Signature") or 0, "minEl": comp.get("MinimumDistinctElements") or 0,
                      "decay": gp.get("DecayPerMass"), "parts": parts})

    others, other_index = [], {}
    for r in resources:
        if r.get("Kind") == "mineable" or r["UUID"] not in spawn:
            continue
        other_index[r["UUID"]] = len(others)
        others.append({"key": r["Key"], "name": r.get("Name") or r["Key"], "kind": r.get("Kind"), "sig": r.get("Signature") or 0})

    for p in places:
        d2 = []
        for u, s in p["d"]:
            if u in rock_index:
                d2.append(["r", rock_index[u], s])
            elif u in other_index:
                d2.append(["o", other_index[u], s])
        p["d"] = d2

    ores = []
    seen = set()
    for c in commodities:
        if c.get("Resistance") is None and c.get("Instability") is None:
            continue
        name = ore_name(c.get("Name"))
        if "PLACEHOLDER" in name or name in seen:
            continue
        seen.add(name)
        ores.append({"name": name, "tier": c.get("Tier") or "", "res": r3(c.get("Resistance")), "inst": r3(c.get("Instability")),
                     "dens": r3(c.get("DensityGPerCc")), "refined": c.get("RefinedVersionName") or "",
                     "volatile": bool(c.get("Volatility") or c.get("VolatilityHealthDecayPerSecond"))})
    ores.sort(key=lambda o: o["name"])

    lasers = []
    for it in ship_items:
        if it.get("type") != "WeaponMining":
            continue
        cn = it.get("className") or ""
        if re.search(r"test|template|mpuv", cn, re.I):
            continue
        s = it.get("stdItem") or {}
        ml = s.get("MiningLaser") or {}
        if not ml.get("PowerTransfer") or (s.get("Size") or 0) < 1:
            continue
        name = s.get("Name") or re.sub(r"^Mining_Laser_[A-Z]+_", "", cn).replace("_", " ")
        name = re.sub(r"\s*Mining Laser$", "", name)
        lasers.append({"key": cn, "name": name, "size": s.get("Size") or 0, "pmax": r3(ml.get("PowerTransfer")),
                       "pmin": r3(ml.get("MinPowerTransfer")), "opt": r3(ml.get("OptimalRange")), "range": r3(ml.get("MaximumRange")),
                       "ext": r3(ml.get("ExtractionThroughput")), "slots": ml.get("ModuleSlots") or 0, "mods": mods(ml.get("Modifiers")),
                       "maker": (s.get("Manufacturer") or {}).get("Name") or ""})
    lasers.sort(key=lambda l: (l["size"], l["name"]))

    modules, gadgets = [], []
    for it in items:
        s = it.get("stdItem") or {}
        mm = s.get("MiningModule")
        if not mm or "PLACEHOLDER" in (s.get("Name") or "PLACEHOLDER"):
            continue
        cn = it.get("className") or ""
        if re.search(r"test|template", cn, re.I):
            continue
        if not mods(mm.get("Modifiers")) and not clean_desc(s.get("DescriptionData")):
            continue
        entry = {"key": cn, "name": re.sub(r"\s*Module$", "", s.get("Name")), "mods": mods(mm.get("Modifiers")),
                 "desc": clean_desc(s.get("DescriptionData")), "maker": (s.get("Manufacturer") or {}).get("Name") or ""}
        if it.get("type") == "MiningModifier":
            entry["active"] = (mm.get("Type") == "Active")
            if entry["active"]:
                entry["uses"] = mm.get("Charges") or 0
                entry["secs"] = mm.get("Lifetime") or 0
            modules.append(entry)
        elif it.get("type") == "Gadget" and cn.lower().startswith("mining_gadget"):
            gadgets.append(entry)
    modules.sort(key=lambda m: (m["active"], m["name"]))
    gadgets.sort(key=lambda m: m["name"])

    return {"decayPerMass": 0.2, "ores": ores, "rocks": rocks, "others": others, "places": places,
            "lasers": lasers, "modules": modules, "gadgets": gadgets}


def conv_req(node):
    kind = node.get("Kind")
    if kind == "resource":
        return {"r": node.get("Name"), "q": r3(node.get("QuantityScu")), "mq": node.get("MinQuality") or 0}
    if kind == "item":
        return {"i": node.get("Name"), "q": node.get("Quantity") or 1, "mq": node.get("MinQuality") or 0}
    out = {"n": node.get("Name") or node.get("Key") or ""}
    if node.get("RequiredCount") not in (None, 1):
        out["k"] = node.get("RequiredCount")
    ms = []
    for m in node.get("Modifiers") or []:
        segs = [[s.get("QualityMin"), s.get("QualityMax"), r3(s.get("ModifierAtStart")), r3(s.get("ModifierAtEnd"))]
                for s in (m.get("ValueSegments") or [])]
        if not segs:
            q, mr = m.get("QualityRange") or {}, m.get("ModifierRange") or {}
            segs = [[q.get("Min", 0), q.get("Max", 1000), r3(mr.get("AtMinQuality", 1)), r3(mr.get("AtMaxQuality", 1))]]
        ms.append({"n": m.get("Name") or m.get("Key") or "", "s": segs})
    if ms:
        out["m"] = ms
    out["c"] = [conv_req(c) for c in (node.get("Children") or [])]
    return out


CATEGORY = [
    (r"^WeaponPersonal", "Personal weapons"), (r"^WeaponAttachment", "Weapon attachments"),
    (r"^Char_Armor_Undersuit", "Undersuits"), (r"^Char_Armor_Backpack", "Backpacks"), (r"^Char_Armor_Helmet", "Helmets"),
    (r"^Char_Armor", "Armour"), (r"^Char_Clothing", "Clothing"),
    (r"^WeaponGun", "Ship weapons"), (r"^PowerPlant", "Power plants"), (r"^Cooler", "Coolers"), (r"^Shield", "Shields"),
    (r"^Radar", "Radars"), (r"^QuantumDrive", "Quantum drives"),
    (r"^WeaponMining|^MiningModifier", "Mining gear"), (r"^Salvage|^TractorBeam", "Salvage and tractor"),
]


def category(t):
    for pat, name in CATEGORY:
        if re.search(pat, t or ""):
            return name
    return "Other"


def build_blueprints(src):
    bps_in = load(os.path.join(src, "blueprints.json"))
    by_uuid, bps = {}, []
    for b in bps_in:
        out = b.get("Output") or {}
        if not out.get("Name"):
            continue
        tier = (b.get("Tiers") or [{}])[0]
        root = tier.get("Requirements") or {}
        e = {"id": b["Key"], "n": out.get("Name"), "c": category(out.get("Type")), "t": out.get("Type") or "",
             "st": out.get("Subtype") if out.get("Subtype") not in (None, "UNDEFINED") else "", "g": str(out.get("Grade") or ""),
             "ct": tier.get("CraftTimeSeconds") or 0, "req": [conv_req(c) for c in (root.get("Children") or [])], "pools": []}
        if (b.get("Availability") or {}).get("Default"):
            e["def"] = 1
        by_uuid[b["UUID"]] = len(bps)
        bps.append(e)

    pools, pool_index, missions, seen = [], {}, [], {}
    for f in sorted(glob.glob(os.path.join(src, "contracts", "*.json"))):
        c = load(f)
        if not c.get("Blueprints") or c.get("NotForRelease") or c.get("WorkInProgress"):
            continue
        refs = []
        for p in c["Blueprints"]:
            ids = sorted({by_uuid[x["BlueprintUUID"]] for x in (p.get("PoolContents") or []) if x.get("BlueprintUUID") in by_uuid})
            if not ids:
                continue
            pu = p.get("PoolUUID")
            if pu not in pool_index:
                pool_index[pu] = len(pools)
                pools.append(ids)
                for i in ids:
                    bps[i]["pools"].append(pool_index[pu])
            refs.append([pool_index[pu], r3(p.get("Chance") if p.get("Chance") is not None else 1)])
        if not refs:
            continue
        title = (c.get("DisplayTitle") or c.get("Title") or c.get("DebugName") or "").strip()
        title = re.sub(r"\s+", " ", title)
        giver = c.get("MissionGiver") or (c.get("Faction") or {}).get("Name") or ""
        kind = (c.get("MissionType") or {}).get("Name") or ""
        rank = (c.get("MinStanding") or {}).get("Name") or ""
        locs = sorted({l.get("Name") for l in (c.get("AvailabilityLocations") or [])
                       if l.get("Name") and not re.match(r"^Region[A-Z0-9]?$", l.get("Name"))})
        rep = sum((x.get("Amount") or 0) for x in (c.get("ReputationGained") or []) if isinstance(x, dict))
        systems = sorted({(l.get("Name") if isinstance(l, dict) else str(l)) for l in (c.get("RequiredLocations") or []) if l})
        key = (title, giver, kind, rank, json.dumps(refs))
        if key in seen:
            m = missions[seen[key]]
            m["loc"] = sorted(set(m["loc"]) | set(locs))
            m["sys"] = sorted(set(m["sys"]) | set(systems))
            m["x"] += 1
            continue
        seen[key] = len(missions)
        missions.append({"t": title, "giver": giver, "kind": kind, "rank": rank, "ri": c.get("RankIndex"),
                         "rep": rep, "illegal": 1 if c.get("Illegal") else 0,
                         "loc": locs, "sys": systems, "pools": refs, "x": 1})
    for m in missions:
        if len(m["loc"]) > 12:
            m["locMore"] = len(m["loc"]) - 12
            m["loc"] = m["loc"][:12]
    return {"bps": bps, "pools": pools, "missions": missions}


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    src, dst = sys.argv[1], sys.argv[2]
    os.makedirs(dst, exist_ok=True)
    subject, date = patch_name(src)
    meta = {"patch": subject, "date": date, "source": "StarCitizenWiki/scunpacked-data"}
    mining = build_mining(src)
    mining["meta"] = meta
    bp = build_blueprints(src)
    bp["meta"] = meta
    for name, data in (("mining.json", mining), ("blueprints.json", bp)):
        path = os.path.join(dst, name)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        print(name, os.path.getsize(path), "bytes")
    print("patch:", subject, date)
    print("mining:", {k: len(v) for k, v in mining.items() if isinstance(v, list)})
    print("blueprints:", {k: len(v) for k, v in bp.items() if isinstance(v, list)},
          "with source:", sum(1 for b in bp["bps"] if b["pools"]), "default:", sum(1 for b in bp["bps"] if b.get("def")))


if __name__ == "__main__":
    main()
