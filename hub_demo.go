package main

// The made-up hub for demo mode. Every player, org and post in here is
// fictional and exists only so the Social and Org screens have something to
// show. Nothing is saved, and nothing here leaves the helper.
//
// A few scripted reactions make the demo feel alive: bots accept friend
// requests, answer ready checks, respond to beacons and so on.

import (
	"encoding/json"
	"strings"
	"time"
)

type demoStep struct {
	at time.Time
	fn func(h *hubService)
}

type hubDemo struct {
	online map[string]bool // bots shown as online
	queue  []demoStep
	bots   map[string]*hubUser // by handle
	orgs   map[string]*hubOrg  // by tag
	party  *hubParty
	lines  int
}

func (d *hubDemo) after(h *hubService, wait time.Duration, fn func(h *hubService)) {
	if len(d.queue) < 200 {
		d.queue = append(d.queue, demoStep{at: h.now().Add(wait), fn: fn})
	}
}

func j(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

type obj = map[string]any

// demoTick runs the scripted steps that are due and keeps the bots' posts
// from running out. It reports whether anything changed.
func (h *hubService) demoTick(now time.Time) bool {
	d := h.demo
	changed := false
	var later []demoStep
	due := d.queue
	d.queue = nil
	for _, s := range due {
		if now.Before(s.at) {
			later = append(later, s)
			continue
		}
		s.fn(h)
		changed = true
	}
	d.queue = append(later, d.queue...)
	soon := now.Add(20 * time.Minute).UnixMilli()
	fresh := now.Add(90 * time.Minute).UnixMilli()
	for _, b := range h.d.Beacons {
		if x := h.d.Users[b.By]; x != nil && x.Bot && b.Until < soon {
			b.Until = fresh
			changed = true
		}
	}
	for _, l := range h.d.LFG {
		if x := h.d.Users[l.By]; x != nil && x.Bot && l.Until < soon {
			l.Until = fresh
			changed = true
		}
	}
	return changed
}

func newDemoHubService() *hubService {
	h := newHubService()
	d := &hubDemo{online: map[string]bool{}, bots: map[string]*hubUser{}, orgs: map[string]*hubOrg{}}
	h.demo = d
	h.d.Name = "Demo hub"
	h.d.Motd = "Everything on this hub is made up: the players, the orgs and the posts."
	now := h.ms()
	hour := int64(3600_000)

	bot := func(handle, display, status string, online bool, activity, place, ship, bio string, ships ...string) *hubUser {
		u := &hubUser{ID: newID("u"), Handle: handle, Display: display, Status: status, Activity: activity, Place: place,
			Ship: ship, Bio: bio, Ships: ships, Created: now - 90*24*hour, Bot: true, Open: true}
		u.fix()
		h.d.Users[u.ID] = u
		h.byHandle[strings.ToLower(handle)] = u.ID
		d.bots[handle] = u
		if online {
			d.online[u.ID] = true
			h.onl[u.ID] = true
		}
		return u
	}
	vex := bot("Vex_Ardent", "Vex", "online", true, "Mining run", "Aaron Halo", "MOLE", "Rocks, mostly. Runs the Deep Works.", "MOLE", "Prospector", "Cutlass Black")
	mole := bot("MoleRat", "", "busy", true, "Waiting on the refinery", "ARC-L1 Wide Forest Station", "Prospector", "", "Prospector", "ROC")
	kes := bot("Kestrel-9", "Kestrel", "online", true, "Bounty hunting", "Crusader", "Gladius", "Will escort for snacks.", "Gladius", "Vanguard Warden")
	juno := bot("Juno_Wraith", "Juno", "away", true, "Back in ten", "Area18", "", "", "Prospector")
	tibbs := bot("OldManTibbs", "Tibbs", "online", false, "Hauling", "Lorville", "Caterpillar", "Slow and steady.", "Caterpillar", "Hull A")
	sable := bot("Sable_Quill", "Sable", "online", true, "Medical standby", "Orison", "Cutlass Red", "Lantern Court medic.", "Cutlass Red")
	brix := bot("Brix", "", "online", false, "", "", "", "", "Aurora MR")
	nova := bot("Nova_Finch", "Nova", "online", true, "Salvage", "Yela asteroid belt", "Vulture", "", "Vulture", "Cutter")
	doc := bot("DocHalloran", "Doc", "online", true, "Dispatch", "Orison", "Apollo Medivac", "If you are down, light a beacon.", "Apollo Medivac", "Cutlass Red")
	rook := bot("Rook_Marlow", "Rook", "busy", true, "Contract work", "Pyro", "Hornet", "", "Hornet", "Redeemer")
	tibbs.Seen = now - 3*hour
	brix.Seen = now - 26*hour

	run := func(u *hubUser, op string, a any) map[string]any {
		r, e := hubOps[op](h, u, j(a))
		if e != nil {
			panic("demo seed: " + op + ": " + e.Msg)
		}
		m, _ := r.(map[string]any)
		return m
	}
	friends := func(a, b *hubUser) { a.Friends[b.ID], b.Friends[a.ID] = now-30*24*hour, now-30*24*hour }
	friends(vex, mole)
	friends(vex, nova)
	friends(kes, rook)
	friends(doc, sable)

	// Orgs
	mdw := h.d.Orgs[run(vex, "org.create", obj{"name": "Meridian Deep Works", "tag": "MDW", "recruiting": "apply", "color": "#35d0c0",
		"focus": []string{"mining", "industry", "logistics"},
		"about": "We dig, we refine, we haul.\n\nMining nights twice a week, salvage on the side. New miners welcome: bring a Prospector or sit on a MOLE laser."})["orgId"].(string)]
	lntn := h.d.Orgs[run(doc, "org.create", obj{"name": "Lantern Court", "tag": "LNTN", "recruiting": "open", "color": "#f87171",
		"focus": []string{"medical", "rescue"}, "about": "Volunteer rescue. Light a beacon and we come, no questions and no fee."})["orgId"].(string)]
	bkc := h.d.Orgs[run(rook, "org.create", obj{"name": "Black Kite Company", "tag": "BKC", "recruiting": "apply", "color": "#a78bfa",
		"focus": []string{"mercenary", "pvp", "security"}, "about": "Contract security and escort. Paid work only."})["orgId"].(string)]
	d.orgs["MDW"], d.orgs["LNTN"], d.orgs["BKC"] = mdw, lntn, bkc
	mdw.Created, lntn.Created, bkc.Created = now-200*24*hour, now-120*24*hour, now-60*24*hour
	mdw.Motd = "Mining night is on: check the calendar and pick a slot."
	join := func(o *hubOrg, u *hubUser, rank string, roles ...string) {
		if e := h.addMember(o, u); e != nil {
			panic("demo seed: " + e.Msg)
		}
		o.Members[u.ID].Rank = rank
		o.Members[u.ID].Roles = roles
		o.Members[u.ID].Joined = now - 60*24*hour
	}
	mdw.Members[vex.ID].Roles = []string{"MOLE pilot", "Refining"}
	join(mdw, mole, "r2", "Laser operator", "Scout")
	join(mdw, nova, "r3", "Salvage", "Escort")
	join(mdw, tibbs, "r4", "Hauler")
	join(mdw, brix, "r5")
	join(lntn, sable, "r2", "Medic")
	join(bkc, kes, "r3", "Fighter pilot")

	post := run(vex, "org.post", obj{"orgId": mdw.ID, "title": "Welcome to the Deep Works", "pin": true,
		"text": "Read this first.\n\n1. Mining nights are in the calendar. Answer so we can plan lasers.\n2. Refined ore goes on the ledger before it is sold.\n3. If you get stuck out there, light a beacon for the org."})
	_ = post
	run(mole, "org.post", obj{"orgId": mdw.ID, "title": "Refinery rota this week",
		"text": "ARC-L1 has the short queue right now. I am there most evenings and can pick up finished jobs."})
	mdw.Posts[0].At = now - 20*24*hour
	mdw.Posts[1].At = now - 26*hour

	night := run(vex, "org.op", obj{"orgId": mdw.ID, "op": obj{"title": "Aaron Halo mining night", "kind": "Mining", "start": now + 26*hour, "minutes": 180,
		"place": "ARC-L1 Wide Forest Station", "brief": "Meet at ARC-L1, fly out together. Two MOLEs if we have the crew. Bring food and water.",
		"slots": []obj{{"role": "MOLE pilot", "count": 2}, {"role": "Laser operator", "count": 6}, {"role": "Escort", "count": 3}, {"role": "Hauler", "count": 2}}}})["id"].(string)
	run(vex, "org.rsvp", obj{"orgId": mdw.ID, "opId": night, "answer": "yes", "role": "MOLE pilot"})
	run(mole, "org.rsvp", obj{"orgId": mdw.ID, "opId": night, "answer": "yes", "role": "Laser operator"})
	run(nova, "org.rsvp", obj{"orgId": mdw.ID, "opId": night, "answer": "maybe", "role": "Escort"})
	run(tibbs, "org.rsvp", obj{"orgId": mdw.ID, "opId": night, "answer": "yes", "role": "Hauler"})
	sweep := run(nova, "org.op", obj{"orgId": mdw.ID, "op": obj{"title": "Salvage sweep", "kind": "Salvage", "start": now + 3*24*hour + 2*hour, "minutes": 120,
		"place": "Yela asteroid belt", "brief": "Wrecks off Yela. Vultures strip, one hauler collects.",
		"slots": []obj{{"role": "Salvage", "count": 4}, {"role": "Hauler", "count": 1}}}})["id"].(string)
	run(nova, "org.rsvp", obj{"orgId": mdw.ID, "opId": sweep, "answer": "yes", "role": "Salvage"})
	run(vex, "org.op", obj{"orgId": mdw.ID, "op": obj{"title": "Org meeting", "kind": "Meeting", "start": now + 6*24*hour, "minutes": 60,
		"place": "Area18", "brief": "Plans for next month, and who wants to learn the MOLE."}})

	run(vex, "org.ledger", obj{"orgId": mdw.ID, "entry": obj{"kind": "in", "amount": 420000, "what": "Quantainium run, org share", "who": "Vex_Ardent"}})
	run(mole, "org.ledger", obj{"orgId": mdw.ID, "entry": obj{"kind": "out", "amount": 38000, "what": "Refinery fees", "who": "MoleRat"}})
	run(vex, "org.ledger", obj{"orgId": mdw.ID, "entry": obj{"kind": "in", "amount": 150000, "what": "Salvage contract", "who": "Nova_Finch"}})
	mdw.Ledger[0].At, mdw.Ledger[1].At, mdw.Ledger[2].At = now-9*24*hour, now-8*24*hour, now-2*24*hour

	run(vex, "org.stance", obj{"orgId": mdw.ID, "otherId": lntn.ID, "stance": "ally", "note": "They pull us out when it goes wrong. Treat them well."})
	run(doc, "org.stance", obj{"orgId": lntn.ID, "otherId": mdw.ID, "stance": "friendly"})
	run(rook, "org.stance", obj{"orgId": bkc.ID, "otherId": mdw.ID, "stance": "unfriendly"})
	run(vex, "org.stance", obj{"orgId": mdw.ID, "otherId": bkc.ID, "stance": "neutral", "note": "Hired them once. Keep it professional."})
	run(juno, "org.apply", obj{"orgId": mdw.ID, "note": "I mine most evenings and own a Prospector. Happy to sit on a MOLE laser too."})

	// A party that is already under way
	pid := run(vex, "party.create", obj{"name": "Halo run"})["partyId"].(string)
	p := h.d.Parties[pid]
	d.party = p
	run(vex, "party.set", obj{"objective": "Fill the MOLE twice, refine at ARC-L1", "rally": "ARC-L1 Wide Forest Station", "voice": "Voice: org channel 2", "open": true})
	for _, b := range []*hubUser{mole, nova} {
		if e := h.joinParty(p, b); e != nil {
			panic("demo seed: " + e.Msg)
		}
	}
	run(vex, "party.me", obj{"role": "MOLE pilot", "squad": "Dig"})
	run(mole, "party.me", obj{"role": "Laser", "squad": "Dig"})
	run(nova, "party.me", obj{"role": "Escort", "squad": "Cover"})
	run(vex, "party.say", obj{"text": "Undocking in five. Lasers warm."})
	run(nova, "party.say", obj{"text": "Flying cover. Scopes are clear."})

	// Things on the boards
	run(kes, "beacon.post", obj{"kind": "escort", "place": "Yela", "note": "Hauling to ARC-L1 and would like a wingman.", "scope": "hub", "minutes": 90})
	run(mole, "beacon.post", obj{"kind": "refuel", "place": "Aaron Halo", "note": "Ran dry while scanning. Hydrogen only.", "scope": "org:" + mdw.ID, "minutes": 90})
	run(nova, "lfg.post", obj{"activity": "salvage", "title": "Salvage sweep, two scrapers wanted", "note": "I strip, you strip, we split even.", "place": "Yela asteroid belt",
		"slots": 2, "voice": true, "scope": "hub", "minutes": 240})
	run(kes, "lfg.post", obj{"activity": "bounty", "title": "Bounties tonight, bring a fighter", "note": "Working up from the easy ones.", "place": "Crusader",
		"slots": 3, "voice": true, "scope": "hub", "minutes": 240})
	run(doc, "lfg.post", obj{"activity": "medical", "title": "Rescue standby crew", "note": "Sit in the Medivac with me and answer beacons.", "place": "Orison",
		"slots": 2, "voice": false, "scope": "hub", "minutes": 240})
	return h
}

// demoWelcome gives a new player in the demo a place in the made-up world.
func (h *hubService) demoWelcome(u *hubUser) {
	d := h.demo
	now := h.ms()
	for _, name := range []string{"Vex_Ardent", "MoleRat", "Kestrel-9", "Sable_Quill", "OldManTibbs"} {
		if b := d.bots[name]; b != nil && h.d.Users[b.ID] != nil {
			u.Friends[b.ID], b.Friends[u.ID] = now, now
		}
	}
	if nova := d.bots["Nova_Finch"]; nova != nil && h.d.Users[nova.ID] != nil {
		u.ReqIn[nova.ID], nova.ReqOut[u.ID] = now, now
		h.notify(u, "friend-request", nova.Handle+" wants to be your friend.", map[string]string{"type": "friend", "id": nova.ID})
	}
	if mdw := d.orgs["MDW"]; mdw != nil && h.d.Orgs[mdw.ID] != nil && len(mdw.Members) < maxOrgMembers {
		if h.addMember(mdw, u) == nil {
			mdw.Members[u.ID].Rank = "r2" // Officer, so the demo shows what officers can do
			h.notify(u, "org", "You were accepted into "+mdw.label()+".", mdw.ref())
			if len(mdw.Ops) > 0 {
				h.notify(u, "org-op", "New operation in "+mdw.label()+": "+mdw.Ops[0].Title, map[string]string{"type": "op", "id": mdw.Ops[0].ID, "org": mdw.ID})
			}
		}
	}
	if p := d.party; p != nil && h.d.Parties[p.ID] != nil {
		if vex := h.d.Users[p.Leader]; vex != nil && h.invitePlayer(p, vex, u, false) == nil {
			h.notify(u, "party-invite", vex.Handle+" invited you to “"+p.Name+"”.", map[string]string{"type": "party", "id": p.ID})
		}
	}
	if lntn, doc := d.orgs["LNTN"], d.bots["DocHalloran"]; lntn != nil && doc != nil && h.d.Orgs[lntn.ID] != nil {
		inv := hubInvite{From: doc.ID, At: now}
		lntn.Invited[u.ID], u.OrgInv[lntn.ID] = inv, inv
		h.notify(u, "org-invite", doc.Handle+" invited you to join "+lntn.label()+".", lntn.ref())
	}
}

// demoAct lets a bot do something, as if it had tapped the button.
func (h *hubService) demoAct(bot *hubUser, op string, a any) {
	if bot == nil || h.d.Users[bot.ID] == nil {
		return
	}
	hubOps[op](h, bot, j(a))
}

var demoReplies = []string{"Copy.", "On it.", "Give me two minutes.", "Sounds good.", "Heading your way."}

// demoReact schedules what the bots do in answer to the player.
func (h *hubService) demoReact(u *hubUser, op string, args json.RawMessage, res any) {
	d := h.demo
	uid := u.ID
	var in struct {
		ID, UserID, Handle, OrgID string
		Start, Accept             bool
	}
	json.Unmarshal(args, &in) // only some operations have these; the rest stay empty
	out, _ := res.(map[string]any)
	sec := time.Second
	player := func(h *hubService) *hubUser { return h.d.Users[uid] }

	switch op {
	case "friend.add":
		for id := range u.ReqOut {
			if b := h.d.Users[id]; b != nil && b.Bot {
				d.after(h, 3*sec, func(h *hubService) { h.demoAct(b, "friend.answer", obj{"id": uid, "accept": true}) })
			}
		}
	case "party.invite":
		b := h.d.Users[in.ID]
		pid, _ := out["partyId"].(string)
		if b == nil || !b.Bot || pid == "" {
			return
		}
		d.after(h, 3*sec, func(h *hubService) {
			if b.Party == "" {
				h.demoAct(b, "party.join", obj{"partyId": pid})
				return
			}
			h.demoAct(b, "party.decline", obj{"partyId": pid})
			h.notify(player(h), "party", b.Handle+" is busy in another party right now.", nil)
		})
	case "party.join":
		p := h.partyOf(u)
		if p == nil {
			return
		}
		if l := h.d.Users[p.Leader]; l != nil && l.Bot {
			d.after(h, 2*sec, func(h *hubService) {
				if me := player(h); me != nil {
					h.demoAct(l, "party.say", obj{"text": "Welcome aboard, " + me.Handle + ". Pick a role when you are ready."})
				}
			})
			// A ready check a little later, so the player gets to answer one.
			d.after(h, 8*sec, func(h *hubService) {
				p := h.partyOf(l)
				if p == nil || p.Leader != l.ID || player(h) == nil || p.member(uid) == nil {
					return
				}
				h.demoAct(l, "party.ready", obj{"start": true})
				wait := 2 * sec
				for _, m := range p.Members {
					if b := h.d.Users[m.ID]; b != nil && b.Bot && b.ID != l.ID {
						h.demo.after(h, wait, func(h *hubService) { h.demoAct(b, "party.ready", obj{"answer": true}) })
						wait += 2 * sec
					}
				}
			})
		}
	case "party.ready":
		p := h.partyOf(u)
		if !in.Start || p == nil {
			return
		}
		wait := 2 * sec
		for _, m := range p.Members {
			if b := h.d.Users[m.ID]; b != nil && b.Bot {
				d.after(h, wait, func(h *hubService) { h.demoAct(b, "party.ready", obj{"answer": true}) })
				wait += 2 * sec
			}
		}
	case "party.say":
		p := h.partyOf(u)
		if p == nil {
			return
		}
		for _, m := range p.Members {
			if b := h.d.Users[m.ID]; b != nil && b.Bot {
				d.lines++
				line := demoReplies[d.lines%len(demoReplies)]
				d.after(h, 3*sec, func(h *hubService) { h.demoAct(b, "party.say", obj{"text": line}) })
				break
			}
		}
	case "beacon.post":
		bid, _ := out["id"].(string)
		b := h.beacon(bid)
		if b == nil {
			return
		}
		pick := map[string]string{"medical": "Sable_Quill", "rescue": "DocHalloran", "combat": "Kestrel-9", "escort": "Kestrel-9",
			"refuel": "MoleRat", "repair": "MoleRat"}[b.Kind]
		order := []string{pick, "Vex_Ardent", "Sable_Quill", "Kestrel-9", "MoleRat", "DocHalloran", "Nova_Finch"}
		for _, name := range order {
			if helper := d.bots[name]; helper != nil && h.d.Users[helper.ID] != nil && h.inScope(u, helper, b.Scope) {
				d.after(h, 5*sec, func(h *hubService) { h.demoAct(helper, "beacon.respond", obj{"id": bid, "state": "coming"}) })
				break
			}
		}
	case "lfg.post":
		lid, _ := out["id"].(string)
		l := h.lfg(lid)
		if l == nil {
			return
		}
		for _, name := range []string{"Kestrel-9", "Juno_Wraith", "Sable_Quill", "OldManTibbs", "Vex_Ardent"} {
			if b := d.bots[name]; b != nil && h.d.Users[b.ID] != nil && h.inScope(u, b, l.Scope) {
				note := "Count me in."
				if b.Ship != "" {
					note = "Count me in. I can bring the " + b.Ship + "."
				}
				d.after(h, 6*sec, func(h *hubService) { h.demoAct(b, "lfg.ask", obj{"id": lid, "note": note}) })
				break
			}
		}
	case "lfg.answer":
		b := h.d.Users[in.UserID]
		pid, _ := out["partyId"].(string)
		if b != nil && b.Bot && in.Accept && pid != "" {
			d.after(h, 3*sec, func(h *hubService) {
				if b.Party == "" {
					h.demoAct(b, "party.join", obj{"partyId": pid})
				}
			})
		}
	case "lfg.ask":
		l := h.lfg(in.ID)
		if l == nil {
			return
		}
		if b := h.d.Users[l.By]; b != nil && b.Bot {
			d.after(h, 4*sec, func(h *hubService) { h.demoAct(b, "lfg.answer", obj{"id": l.ID, "userId": uid, "accept": true}) })
		}
	case "org.apply":
		o := h.d.Orgs[in.OrgID]
		if o == nil || o.Applied[uid] == nil {
			return
		}
		if owner := h.d.Users[o.Owner]; owner != nil && owner.Bot {
			d.after(h, 6*sec, func(h *hubService) {
				h.demoAct(owner, "org.application", obj{"orgId": o.ID, "userId": uid, "accept": true})
			})
		}
	case "org.invite":
		o := h.d.Orgs[in.OrgID]
		var b *hubUser
		if in.UserID != "" {
			b = h.d.Users[in.UserID]
		} else {
			b = h.userByHandle(in.Handle)
		}
		if o != nil && b != nil && b.Bot {
			d.after(h, 4*sec, func(h *hubService) { h.demoAct(b, "org.inviteAnswer", obj{"orgId": o.ID, "accept": true}) })
		}
	case "org.op":
		o := h.d.Orgs[in.OrgID]
		opID, _ := out["id"].(string)
		if o == nil || opID == "" {
			return
		}
		wait, n := 4*sec, 0
		for _, id := range sortedKeys(o.Members) {
			b := h.d.Users[id]
			if b == nil || !b.Bot || n >= 3 {
				continue
			}
			answer := []string{"yes", "maybe", "yes"}[n]
			d.after(h, wait, func(h *hubService) { h.demoAct(b, "org.rsvp", obj{"orgId": o.ID, "opId": opID, "answer": answer}) })
			wait += 3 * sec
			n++
		}
	}
}
