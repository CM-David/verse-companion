package main

// What each player gets to see. A player's view is cut into named parts
// ("friends", "party", "org:<id>"…). Each part is hashed, so a helper that
// already has a part does not get it sent again.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"
	"strings"
	"time"
)

type hubStateAnswer struct {
	Rev    int64                      `json:"rev"`
	Parts  map[string]json.RawMessage `json:"parts"`
	Hashes map[string]string          `json:"hashes"`
	Gone   []string                   `json:"gone"`
}

func (h *hubService) brief(x *hubUser) map[string]any {
	if x == nil {
		return map[string]any{"id": "", "handle": "(gone)", "display": ""}
	}
	return map[string]any{"id": x.ID, "handle": x.Handle, "display": x.Display}
}

// lastSeen is when a player was last around; 0 while they are online (or hidden).
func (h *hubService) lastSeen(x *hubUser) int64 {
	if x.Status == "hidden" || h.isOnline(x.ID) {
		return 0
	}
	if t, ok := h.seen[x.ID]; ok {
		return t.UnixMilli()
	}
	return x.Seen
}

// profile is what friends, party members and org-mates see of a player.
func (h *hubService) profile(x *hubUser) map[string]any {
	on := h.shownOnline(x)
	status := "offline"
	if on {
		status = x.Status
	}
	return map[string]any{
		"id": x.ID, "handle": x.Handle, "display": x.Display, "online": on, "status": status, "seen": h.lastSeen(x),
		"activity": x.Activity, "place": x.Place, "ship": x.Ship, "open": x.Open, "bio": x.Bio,
	}
}

func (h *hubService) scopeName(scope string) string {
	if id, ok := strings.CutPrefix(scope, "org:"); ok {
		if o := h.d.Orgs[id]; o != nil {
			return o.label()
		}
	}
	return ""
}

// partsFor builds everything one player may see. Callers hold h.mu.
func (h *hubService) partsFor(u *hubUser) map[string]any {
	parts := map[string]any{}

	online := 0
	for id := range h.d.Users {
		if x := h.d.Users[id]; h.shownOnline(x) {
			online++
		}
	}
	parts["hub"] = map[string]any{
		"name": h.d.Name, "motd": h.d.Motd, "users": len(h.d.Users), "online": online,
		"admin": h.isAdmin(u), "registration": h.d.Registration, "api": hubAPI, "demo": h.demo != nil,
	}

	parts["me"] = map[string]any{
		"id": u.ID, "handle": u.Handle, "display": u.Display, "status": u.Status, "activity": u.Activity, "place": u.Place,
		"ship": u.Ship, "open": u.Open, "bio": u.Bio, "ships": strList(u.Ships), "created": u.Created,
		"admin": h.isAdmin(u), "partyId": u.Party, "orgIds": strList(u.Orgs),
	}

	friends := []map[string]any{}
	for _, id := range sortedKeys(u.Friends) {
		x := h.d.Users[id]
		if x == nil {
			continue
		}
		f := h.profile(x)
		f["ships"] = strList(x.Ships)
		f["since"] = u.Friends[id]
		f["party"] = nil
		if p := h.partyOf(x); p != nil {
			f["party"] = map[string]any{"id": p.ID, "name": p.Name, "open": p.Open, "size": len(p.Members), "mine": p.ID == u.Party}
		}
		friends = append(friends, f)
	}
	sort.SliceStable(friends, func(i, j int) bool {
		a, b := friends[i], friends[j]
		if a["online"] != b["online"] {
			return a["online"].(bool)
		}
		return lessFold(a["handle"].(string), b["handle"].(string))
	})
	parts["friends"] = friends

	reqList := func(m map[string]int64) []map[string]any {
		out := []map[string]any{}
		for _, id := range sortedKeys(m) {
			if x := h.d.Users[id]; x != nil {
				r := h.brief(x)
				r["at"] = m[id]
				out = append(out, r)
			}
		}
		sort.SliceStable(out, func(i, j int) bool { return out[i]["at"].(int64) > out[j]["at"].(int64) })
		return out
	}
	parts["requests"] = map[string]any{"in": reqList(u.ReqIn), "out": reqList(u.ReqOut)}
	parts["blocked"] = reqList(u.Blocked)

	parts["party"] = nil
	if p := h.partyOf(u); p != nil {
		parts["party"] = h.partyView(p, u)
	}
	invites := []map[string]any{}
	for _, pid := range sortedKeys(u.PartyInv) {
		p := h.d.Parties[pid]
		if p == nil {
			continue
		}
		inv := u.PartyInv[pid]
		invites = append(invites, map[string]any{"partyId": p.ID, "name": p.Name, "size": len(p.Members),
			"from": h.brief(h.d.Users[inv.From]), "at": inv.At})
	}
	sort.SliceStable(invites, func(i, j int) bool { return invites[i]["at"].(int64) > invites[j]["at"].(int64) })
	parts["partyInvites"] = invites

	beacons := []map[string]any{}
	for _, b := range h.d.Beacons {
		author := h.d.Users[b.By]
		if author == nil || !h.inScope(author, u, b.Scope) {
			continue
		}
		replies := []map[string]any{}
		for _, id := range sortedKeys(b.Replies) {
			if x := h.d.Users[id]; x != nil {
				r := h.brief(x)
				r["state"], r["at"] = b.Replies[id].State, b.Replies[id].At
				replies = append(replies, r)
			}
		}
		sort.SliceStable(replies, func(i, j int) bool { return replies[i]["at"].(int64) < replies[j]["at"].(int64) })
		beacons = append(beacons, map[string]any{
			"id": b.ID, "kind": b.Kind, "place": b.Place, "note": b.Note, "scope": b.Scope, "scopeName": h.scopeName(b.Scope),
			"by": h.brief(author), "at": b.At, "until": b.Until, "mine": b.By == u.ID,
			"replies": replies, "myState": b.Replies[u.ID].State,
		})
	}
	sort.SliceStable(beacons, func(i, j int) bool { return beacons[i]["at"].(int64) > beacons[j]["at"].(int64) })
	parts["beacons"] = capBoard(beacons)

	lfg := []map[string]any{}
	for _, l := range h.d.LFG {
		author := h.d.Users[l.By]
		if author == nil || !h.inScope(author, u, l.Scope) {
			continue
		}
		v := map[string]any{
			"id": l.ID, "activity": l.Activity, "title": l.Title, "note": l.Note, "place": l.Place, "slots": l.Slots,
			"voice": l.Voice, "scope": l.Scope, "scopeName": h.scopeName(l.Scope), "by": h.brief(author), "at": l.At,
			"until": l.Until, "mine": l.By == u.ID, "accepted": l.accepted(), "asked": false, "myAnswer": "", "asks": []map[string]any{},
		}
		if mine := l.Asks[u.ID]; mine != nil {
			v["asked"], v["myAnswer"] = true, mine.Answer
		}
		if l.By == u.ID {
			asks := []map[string]any{}
			for _, id := range sortedKeys(l.Asks) {
				if x := h.d.Users[id]; x != nil {
					r := h.brief(x)
					r["note"], r["at"], r["answer"] = l.Asks[id].Note, l.Asks[id].At, l.Asks[id].Answer
					asks = append(asks, r)
				}
			}
			sort.SliceStable(asks, func(i, j int) bool { return asks[i]["at"].(int64) < asks[j]["at"].(int64) })
			v["asks"] = asks
		}
		lfg = append(lfg, v)
	}
	sort.SliceStable(lfg, func(i, j int) bool { return lfg[i]["at"].(int64) > lfg[j]["at"].(int64) })
	parts["lfg"] = capBoard(lfg)

	orgInv := []map[string]any{}
	for _, oid := range sortedKeys(u.OrgInv) {
		o := h.d.Orgs[oid]
		if o == nil {
			continue
		}
		inv := u.OrgInv[oid]
		orgInv = append(orgInv, map[string]any{"orgId": o.ID, "name": o.Name, "tag": o.Tag, "color": o.Color,
			"members": len(o.Members), "from": h.brief(h.d.Users[inv.From]), "at": inv.At})
	}
	sort.SliceStable(orgInv, func(i, j int) bool { return orgInv[i]["at"].(int64) > orgInv[j]["at"].(int64) })
	parts["orgInvites"] = orgInv

	items := make([]hubNotice, 0, len(u.Notices))
	unread := 0
	for i := len(u.Notices) - 1; i >= 0; i-- {
		items = append(items, u.Notices[i])
		if u.Notices[i].ID > u.NoticeRead {
			unread++
		}
	}
	parts["notices"] = map[string]any{"items": items, "unread": unread, "read": u.NoticeRead}

	for _, oid := range u.Orgs {
		if o := h.d.Orgs[oid]; o != nil && o.Members[u.ID] != nil {
			parts["org:"+o.ID] = h.orgView(o, u)
		}
	}
	return parts
}

// capBoard keeps a board (beacons or group posts, newest first) to a size a
// tablet can show: the player's own entries always stay, the oldest of the
// others go first.
func capBoard(list []map[string]any) []map[string]any {
	if len(list) <= maxBoardShown {
		return list
	}
	room := maxBoardShown
	for _, v := range list {
		if v["mine"] == true {
			room--
		}
	}
	out := make([]map[string]any, 0, maxBoardShown)
	for _, v := range list {
		if v["mine"] == true {
			out = append(out, v)
		} else if room > 0 {
			out = append(out, v)
			room--
		}
	}
	return out
}

func (h *hubService) partyView(p *hubParty, u *hubUser) map[string]any {
	members := []map[string]any{}
	for _, m := range p.Members {
		x := h.d.Users[m.ID]
		if x == nil {
			continue
		}
		v := h.profile(x)
		v["role"], v["squad"], v["note"], v["joined"] = m.Role, m.Squad, m.Note, m.Joined
		v["leader"], v["me"] = p.Leader == m.ID, m.ID == u.ID
		v["ready"] = nil
		if p.Ready != nil {
			if ans, ok := p.Ready.Answers[m.ID]; ok {
				v["ready"] = ans
			}
		}
		members = append(members, v)
	}
	invited := []map[string]any{}
	for _, id := range sortedKeys(p.Invited) {
		if x := h.d.Users[id]; x != nil {
			r := h.brief(x)
			r["at"] = p.Invited[id].At
			r["by"] = p.Invited[id].From
			invited = append(invited, r)
		}
	}
	var ready any
	if r := p.Ready; r != nil {
		ready = map[string]any{"by": r.By, "at": r.At, "until": r.Until, "open": !r.Done, "answers": r.Answers}
	}
	chat := p.Chat
	if chat == nil {
		chat = []partyMsg{}
	}
	return map[string]any{
		"id": p.ID, "name": p.Name, "code": p.Code, "leader": p.Leader, "iLead": p.Leader == u.ID,
		"objective": p.Objective, "rally": p.Rally, "voice": p.Voice, "open": p.Open, "created": p.Created,
		"members": members, "invited": invited, "ready": ready, "chat": chat,
	}
}

func (h *hubService) orgView(o *hubOrg, u *hubUser) map[string]any {
	me := o.Members[u.ID]
	canMembers := o.can(me, "members")

	ranks := make([]map[string]any, 0, len(o.Ranks))
	sorted := append([]orgRank(nil), o.Ranks...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Level > sorted[j].Level })
	counts := map[string]int{}
	for _, m := range o.Members {
		counts[m.Rank]++
	}
	for _, r := range sorted {
		perms := map[string]bool{}
		for _, p := range orgPerms {
			perms[p] = r.Perms[p]
		}
		ranks = append(ranks, map[string]any{"id": r.ID, "name": r.Name, "level": r.Level, "perms": perms, "members": counts[r.ID]})
	}

	type shipCount struct {
		name   string
		owners []string
	}
	fleet := map[string]*shipCount{}
	members := []map[string]any{}
	for _, id := range sortedKeys(o.Members) {
		m := o.Members[id]
		x := h.d.Users[id]
		if x == nil {
			continue
		}
		v := h.profile(x)
		rankName := ""
		if r := o.rank(m.Rank); r != nil {
			rankName = r.Name
		}
		v["rank"], v["rankName"], v["level"] = m.Rank, rankName, o.level(m)
		v["roles"], v["note"], v["joined"], v["owner"] = strList(m.Roles), m.Note, m.Joined, o.Owner == id
		v["ships"] = strList(x.Ships)
		members = append(members, v)
		for _, s := range x.Ships {
			k := strings.ToLower(s)
			if fleet[k] == nil {
				fleet[k] = &shipCount{name: s}
			}
			fleet[k].owners = append(fleet[k].owners, x.Handle)
		}
	}
	sort.SliceStable(members, func(i, j int) bool {
		a, b := members[i], members[j]
		if a["level"] != b["level"] {
			return a["level"].(int) > b["level"].(int)
		}
		return lessFold(a["handle"].(string), b["handle"].(string))
	})
	fleetList := []map[string]any{}
	for _, k := range sortedKeys(fleet) {
		f := fleet[k]
		sort.Slice(f.owners, func(i, j int) bool { return lessFold(f.owners[i], f.owners[j]) })
		fleetList = append(fleetList, map[string]any{"ship": f.name, "count": len(f.owners), "owners": f.owners})
	}
	sort.SliceStable(fleetList, func(i, j int) bool {
		if fleetList[i]["count"] != fleetList[j]["count"] {
			return fleetList[i]["count"].(int) > fleetList[j]["count"].(int)
		}
		return lessFold(fleetList[i]["ship"].(string), fleetList[j]["ship"].(string))
	})
	if len(fleetList) > 400 {
		fleetList = fleetList[:400]
	}

	posts := []map[string]any{}
	for _, p := range o.Posts {
		posts = append(posts, map[string]any{"id": p.ID, "title": p.Title, "text": p.Text, "pin": p.Pin,
			"by": h.brief(h.d.Users[p.By]), "at": p.At})
	}
	sort.SliceStable(posts, func(i, j int) bool {
		if posts[i]["pin"] != posts[j]["pin"] {
			return posts[i]["pin"].(bool)
		}
		return posts[i]["at"].(int64) > posts[j]["at"].(int64)
	})

	ops := []map[string]any{}
	for _, op := range o.Ops {
		rsvps := []map[string]any{}
		yes, maybe, no := 0, 0, 0
		taken := map[string]int{}
		for _, id := range sortedKeys(op.RSVP) {
			r := op.RSVP[id]
			x := h.d.Users[id]
			if x == nil {
				continue
			}
			switch r.Answer {
			case "yes":
				yes++
				taken[r.Role]++
			case "maybe":
				maybe++
			default:
				no++
			}
			v := h.brief(x)
			v["answer"], v["role"], v["at"] = r.Answer, r.Role, r.At
			rsvps = append(rsvps, v)
		}
		sort.SliceStable(rsvps, func(i, j int) bool { return rsvps[i]["at"].(int64) < rsvps[j]["at"].(int64) })
		slots := []map[string]any{}
		for _, s := range op.Slots {
			slots = append(slots, map[string]any{"role": s.Role, "count": s.Count, "taken": taken[s.Role]})
		}
		var my any
		if r := op.RSVP[u.ID]; r != nil {
			my = map[string]any{"answer": r.Answer, "role": r.Role}
		}
		ops = append(ops, map[string]any{
			"id": op.ID, "title": op.Title, "kind": op.Kind, "start": op.Start, "minutes": op.Minutes, "place": op.Place,
			"brief": op.Brief, "slots": slots, "by": h.brief(h.d.Users[op.By]), "rsvps": rsvps, "my": my,
			"yes": yes, "maybe": maybe, "no": no,
		})
	}
	sort.SliceStable(ops, func(i, j int) bool { return ops[i]["start"].(int64) < ops[j]["start"].(int64) })

	applications, invites, bans := []map[string]any{}, []map[string]any{}, []map[string]any{}
	if canMembers {
		for _, id := range sortedKeys(o.Applied) {
			if x := h.d.Users[id]; x != nil {
				v := h.brief(x)
				v["note"], v["at"] = o.Applied[id].Note, o.Applied[id].At
				applications = append(applications, v)
			}
		}
		sort.SliceStable(applications, func(i, j int) bool { return applications[i]["at"].(int64) < applications[j]["at"].(int64) })
		for _, id := range sortedKeys(o.Invited) {
			if x := h.d.Users[id]; x != nil {
				v := h.brief(x)
				v["at"] = o.Invited[id].At
				v["by"] = h.brief(h.d.Users[o.Invited[id].From])["handle"]
				invites = append(invites, v)
			}
		}
		for _, id := range sortedKeys(o.Bans) {
			b := o.Bans[id]
			handle := b.Handle
			if x := h.d.Users[id]; x != nil {
				handle = x.Handle
			}
			bans = append(bans, map[string]any{"id": id, "handle": handle, "reason": b.Reason,
				"by": h.brief(h.d.Users[b.By])["handle"], "at": b.At})
		}
	}

	// Diplomacy: every org we have a stance on, and every org that has one on us.
	dip := []map[string]any{}
	seenOrg := map[string]bool{}
	addDip := func(other *hubOrg) {
		if other == nil || seenOrg[other.ID] {
			return
		}
		seenOrg[other.ID] = true
		var ours, theirs any
		if s := o.Stances[other.ID]; s != nil {
			ours = map[string]any{"stance": s.Stance, "note": s.Note, "at": s.At, "by": h.brief(h.d.Users[s.By])["handle"]}
		}
		if s := other.Stances[o.ID]; s != nil {
			theirs = map[string]any{"stance": s.Stance, "at": s.At}
		}
		dip = append(dip, map[string]any{
			"org":  map[string]any{"id": other.ID, "name": other.Name, "tag": other.Tag, "color": other.Color, "members": len(other.Members)},
			"ours": ours, "theirs": theirs,
		})
	}
	for _, id := range sortedKeys(o.Stances) {
		addDip(h.d.Orgs[id])
	}
	for _, id := range sortedKeys(h.d.Orgs) {
		if other := h.d.Orgs[id]; other.ID != o.ID && other.Stances[o.ID] != nil {
			addDip(other)
		}
	}
	sort.SliceStable(dip, func(i, j int) bool {
		return lessFold(dip[i]["org"].(map[string]any)["name"].(string), dip[j]["org"].(map[string]any)["name"].(string))
	})

	lines := []map[string]any{}
	for i := len(o.Ledger) - 1; i >= 0; i-- {
		l := o.Ledger[i]
		lines = append(lines, map[string]any{"id": l.ID, "kind": l.Kind, "amount": l.Amount, "what": l.What, "who": l.Who,
			"by": h.brief(h.d.Users[l.By])["handle"], "at": l.At})
	}

	rankName := ""
	if r := o.rank(me.Rank); r != nil {
		rankName = r.Name
	}
	return map[string]any{
		"id": o.ID, "name": o.Name, "tag": o.Tag, "about": o.About, "focus": strList(o.Focus), "recruiting": o.Recruiting,
		"color": o.Color, "motd": o.Motd, "owner": o.Owner, "created": o.Created, "memberCount": len(o.Members),
		"ranks": ranks,
		"my": map[string]any{"rank": me.Rank, "rankName": rankName, "level": o.level(me), "perms": o.perms(me),
			"owner": o.Owner == u.ID, "roles": strList(me.Roles), "note": me.Note, "joined": me.Joined},
		"members": members, "fleet": fleetList, "posts": posts, "ops": ops,
		"applications": applications, "invites": invites, "bans": bans,
		"diplomacy": dip,
		"ledger":    map[string]any{"balance": o.balance(), "lines": lines},
	}
}

// encodeParts turns a view into JSON plus one short hash per part.
func encodeParts(parts map[string]any) (map[string]json.RawMessage, map[string]string) {
	raw := make(map[string]json.RawMessage, len(parts))
	hashes := make(map[string]string, len(parts))
	for name, v := range parts {
		b, err := json.Marshal(v)
		if err != nil {
			b = []byte("null")
		}
		sum := sha256.Sum256(b)
		raw[name] = b
		hashes[name] = hex.EncodeToString(sum[:8])
	}
	return raw, hashes
}

// look builds a player's view as it is right now. ok is false when the
// account is gone.
func (h *hubService) look(uid string) (raw map[string]json.RawMessage, hashes map[string]string, rev int64, wake chan struct{}, ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	u := h.d.Users[uid]
	if u == nil {
		return nil, nil, 0, nil, false
	}
	raw, hashes = encodeParts(h.partsFor(u))
	return raw, hashes, h.rev, h.wake, true
}

// pollState answers with the parts of a player's view that differ from what
// their helper already has. With wait > 0 it holds the question open until
// something changes (a "long poll"). Holding a poll is also what makes a
// player count as online.
func (h *hubService) pollState(ctx context.Context, uid string, have map[string]string, wait time.Duration) (hubStateAnswer, *hubErr) {
	if wait > hubPollMax {
		wait = hubPollMax
	}
	h.mu.Lock()
	u := h.d.Users[uid]
	if u == nil {
		h.mu.Unlock()
		return hubStateAnswer{}, errNoAccount
	}
	if h.polls[uid] >= maxPollsPerUser || h.totalPolls >= maxPollsTotal {
		h.mu.Unlock()
		return hubStateAnswer{}, &hubErr{Code: "rate", Msg: "Too many connections for this account. Try again in a moment.", Wait: 5}
	}
	if h.pollLimit != nil {
		if ok, wait := h.pollLimit.take(uid); !ok {
			h.mu.Unlock()
			return hubStateAnswer{}, &hubErr{Code: "rate", Msg: "Too many requests for this account. Try again in a moment.", Wait: waitSecs(wait)}
		}
	}
	h.polls[uid]++
	h.totalPolls++
	h.touch(u)
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		h.polls[uid]--
		if h.polls[uid] <= 0 {
			delete(h.polls, uid)
		}
		h.totalPolls--
		if h.d.Users[uid] != nil {
			h.seen[uid] = h.now()
		}
		h.mu.Unlock()
	}()

	var timeout <-chan time.Time
	if wait > 0 {
		t := time.NewTimer(wait)
		defer t.Stop()
		timeout = t.C
	}
	for {
		raw, hashes, rev, wake, ok := h.look(uid)
		if !ok {
			return hubStateAnswer{}, errNoAccount
		}

		ans := hubStateAnswer{Rev: rev, Parts: map[string]json.RawMessage{}, Hashes: hashes, Gone: []string{}}
		for name, b := range raw {
			if have[name] != hashes[name] {
				ans.Parts[name] = b
			}
		}
		for name := range have {
			if _, ok := hashes[name]; !ok {
				ans.Gone = append(ans.Gone, name)
			}
		}
		sort.Strings(ans.Gone)
		if len(ans.Parts) > 0 || len(ans.Gone) > 0 || wait <= 0 {
			return ans, nil
		}
		select {
		case <-wake:
		case <-timeout:
			return ans, nil
		case <-ctx.Done():
			return ans, nil
		}
	}
}
