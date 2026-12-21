package main

// Orgs: membership, a rank ladder with permissions, announcements, an
// operations calendar, diplomacy between orgs and a hand-kept ledger.
//
// Rules in one place:
//   - Every org has exactly one owner. The owner holds the top rank (the
//     rank with the highest level) and nobody else can be given it.
//   - A rank carries permission flags. The owner always has all of them.
//   - You can only act on members whose rank is below yours, and only hand
//     out ranks below yours.
//   - Nobody can grant a permission they do not hold themselves.

import (
	"encoding/json"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// viewOnly marks a field the state shows next to the ones an edit takes
// ("by", "at", a count…). The three edits that replace a whole object
// (org.ranks, org.post, org.op) accept such fields and ignore them, so a
// screen can send back the object it was shown with its changes made.
type viewOnly = json.RawMessage

var orgPerms = []string{"manage", "members", "announce", "ops", "diplomacy", "ledger"}

var orgFocusList = []string{"mining", "salvage", "trading", "cargo", "bounty", "mercenary", "security", "exploration",
	"medical", "rescue", "racing", "piracy", "industry", "logistics", "science", "social", "roleplay", "pvp", "pve", "events"}

var orgRecruiting = []string{"open", "apply", "closed"}
var orgStances = []string{"ally", "friendly", "neutral", "unfriendly", "hostile"}

var reOrgTag = regexp.MustCompile(`^[A-Z0-9]{2,6}$`)
var reColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func defaultRanks() []orgRank {
	return []orgRank{
		{ID: "r1", Name: "Leader", Level: 100, Perms: allPerms()},
		{ID: "r2", Name: "Officer", Level: 80, Perms: map[string]bool{"members": true, "announce": true, "ops": true, "diplomacy": true, "ledger": true}},
		{ID: "r3", Name: "Veteran", Level: 50, Perms: map[string]bool{"ops": true}},
		{ID: "r4", Name: "Member", Level: 30, Perms: map[string]bool{}},
		{ID: "r5", Name: "Recruit", Level: 10, Perms: map[string]bool{}},
	}
}

func allPerms() map[string]bool {
	m := map[string]bool{}
	for _, p := range orgPerms {
		m[p] = true
	}
	return m
}

func (o *hubOrg) rank(id string) *orgRank {
	for i := range o.Ranks {
		if o.Ranks[i].ID == id {
			return &o.Ranks[i]
		}
	}
	return nil
}

func (o *hubOrg) top() *orgRank {
	var t *orgRank
	for i := range o.Ranks {
		if t == nil || o.Ranks[i].Level > t.Level {
			t = &o.Ranks[i]
		}
	}
	return t
}

func (o *hubOrg) lowest() *orgRank {
	var t *orgRank
	for i := range o.Ranks {
		if t == nil || o.Ranks[i].Level < t.Level {
			t = &o.Ranks[i]
		}
	}
	return t
}

// second is the highest rank below the top one.
func (o *hubOrg) second() *orgRank {
	top := o.top()
	var t *orgRank
	for i := range o.Ranks {
		r := &o.Ranks[i]
		if r.ID != top.ID && (t == nil || r.Level > t.Level) {
			t = r
		}
	}
	return t
}

func (o *hubOrg) level(m *orgMember) int {
	if m == nil {
		return 0
	}
	if m.ID == o.Owner {
		return o.top().Level
	}
	if r := o.rank(m.Rank); r != nil {
		return r.Level
	}
	return o.lowest().Level
}

func (o *hubOrg) can(m *orgMember, perm string) bool {
	if m == nil {
		return false
	}
	if m.ID == o.Owner {
		return true
	}
	r := o.rank(m.Rank)
	return r != nil && r.Perms[perm]
}

func (o *hubOrg) perms(m *orgMember) map[string]bool {
	out := map[string]bool{}
	for _, p := range orgPerms {
		out[p] = o.can(m, p)
	}
	return out
}

// heir picks who gets the org when the owner's account goes away: the
// highest-ranked other member, longest-standing first.
func (o *hubOrg) heir(h *hubService) *orgMember {
	var best *orgMember
	for _, id := range sortedKeys(o.Members) {
		m := o.Members[id]
		if m.ID == o.Owner || h.d.Users[m.ID] == nil {
			continue
		}
		if best == nil || o.level(m) > o.level(best) || (o.level(m) == o.level(best) && m.Joined < best.Joined) {
			best = m
		}
	}
	return best
}

// handOver makes next the owner; the old owner steps down one rank.
func (o *hubOrg) handOver(next *orgMember) {
	if old := o.Members[o.Owner]; old != nil {
		old.Rank = o.second().ID
	}
	o.Owner = next.ID
	next.Rank = o.top().ID
}

func (o *hubOrg) label() string { return "[" + o.Tag + "] " + o.Name }

func (o *hubOrg) ref() map[string]string { return map[string]string{"type": "org", "id": o.ID} }

// orgFor finds the org and the player's membership in it.
func (h *hubService) orgFor(u *hubUser, id string) (*hubOrg, *orgMember, *hubErr) {
	o := h.d.Orgs[id]
	if o == nil {
		return nil, nil, errGone("That org is gone.")
	}
	m := o.Members[u.ID]
	if m == nil {
		return nil, nil, errNo("You are not a member of that org.")
	}
	return o, m, nil
}

// orgWith is orgFor plus a permission check.
func (h *hubService) orgWith(u *hubUser, id, perm string) (*hubOrg, *orgMember, *hubErr) {
	o, m, e := h.orgFor(u, id)
	if e != nil {
		return nil, nil, e
	}
	if !o.can(m, perm) {
		return nil, nil, errNo("Your rank in " + o.Name + " does not allow that.")
	}
	return o, m, nil
}

// notifyOrg tells the members who hold perm ("" = everyone), except skip.
func (h *hubService) notifyOrg(o *hubOrg, perm, skip, kind, text string) {
	n := 0
	for _, id := range sortedKeys(o.Members) {
		m := o.Members[id]
		if id == skip || (perm != "" && !o.can(m, perm)) {
			continue
		}
		h.notify(h.d.Users[id], kind, text, o.ref())
		n++
		if n >= maxOrgMembers {
			return
		}
	}
}

func (h *hubService) addMember(o *hubOrg, u *hubUser) *hubErr {
	if o.Members[u.ID] != nil {
		return errTaken("You are already a member.")
	}
	if len(u.Orgs) >= maxOrgsPerUser {
		return errLimit("A player can be in three orgs at most. Leave one first.")
	}
	if len(o.Members) >= maxOrgMembers {
		return errLimit("That org is full.")
	}
	o.Members[u.ID] = &orgMember{ID: u.ID, Rank: o.lowest().ID, Joined: h.ms()}
	u.Orgs = append(u.Orgs, o.ID)
	delete(o.Applied, u.ID)
	delete(o.Invited, u.ID)
	delete(u.OrgInv, o.ID)
	return nil
}

// dropMember takes a player out of an org and cleans up after them.
func (h *hubService) dropMember(o *hubOrg, u *hubUser) {
	delete(o.Members, u.ID)
	keep := u.Orgs[:0]
	for _, id := range u.Orgs {
		if id != o.ID {
			keep = append(keep, id)
		}
	}
	u.Orgs = keep
	for _, op := range o.Ops {
		delete(op.RSVP, u.ID)
	}
	scope := "org:" + o.ID
	keepB := h.d.Beacons[:0]
	for _, b := range h.d.Beacons {
		if b.By == u.ID && b.Scope == scope {
			continue
		}
		keepB = append(keepB, b)
	}
	h.d.Beacons = keepB
	keepL := h.d.LFG[:0]
	for _, l := range h.d.LFG {
		if l.By == u.ID && l.Scope == scope {
			continue
		}
		keepL = append(keepL, l)
	}
	h.d.LFG = keepL
}

// removeOrg deletes an org. note, when set, is sent to its members.
func (h *hubService) removeOrg(o *hubOrg, note string) {
	for id := range o.Members {
		if x := h.d.Users[id]; x != nil {
			h.dropMember(o, x)
			if note != "" && id != o.Owner {
				h.notify(x, "org", note, nil)
			}
		}
	}
	for id := range o.Invited {
		if x := h.d.Users[id]; x != nil {
			delete(x.OrgInv, o.ID)
		}
	}
	for _, other := range h.d.Orgs {
		delete(other.Stances, o.ID)
	}
	scope := "org:" + o.ID
	keepB := h.d.Beacons[:0]
	for _, b := range h.d.Beacons {
		if b.Scope != scope {
			keepB = append(keepB, b)
		}
	}
	h.d.Beacons = keepB
	keepL := h.d.LFG[:0]
	for _, l := range h.d.LFG {
		if l.Scope != scope {
			keepL = append(keepL, l)
		}
	}
	h.d.LFG = keepL
	delete(h.d.Orgs, o.ID)
}

func cleanFocus(in []string) ([]string, *hubErr) {
	var out []string
	for _, f := range in {
		f = strings.ToLower(strings.TrimSpace(f))
		if f == "" || oneOf(f, out) {
			continue
		}
		if !oneOf(f, orgFocusList) {
			return nil, errBad("“" + cleanText(f, 24) + "” is not one of the focus choices.")
		}
		out = append(out, f)
	}
	if len(out) > 3 {
		return nil, errBad("Pick up to three things the org focuses on.")
	}
	return out, nil
}

func (h *hubService) orgNameTaken(name, tag, except string) *hubErr {
	for _, o := range h.d.Orgs {
		if o.ID == except {
			continue
		}
		if name != "" && strings.EqualFold(o.Name, name) {
			return errTaken("Another org on this hub already has that name.")
		}
		if tag != "" && o.Tag == tag {
			return errTaken("Another org on this hub already uses that tag.")
		}
	}
	return nil
}

// ---- create, edit, find ----------------------------------------------------------

func opOrgCreate(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		Name, Tag, About, Recruiting, Color string
		Focus                               []string
	}](a)
	if e != nil {
		return nil, e
	}
	name := cleanText(in.Name, 40)
	if len([]rune(name)) < 3 {
		return nil, errBad("An org name is 3 to 40 characters.")
	}
	tag := strings.ToUpper(strings.TrimSpace(in.Tag))
	if !reOrgTag.MatchString(tag) {
		return nil, errBad("A tag is 2 to 6 letters or numbers, such as MDW.")
	}
	focus, e := cleanFocus(in.Focus)
	if e != nil {
		return nil, e
	}
	if in.Recruiting == "" {
		in.Recruiting = "apply"
	}
	if !oneOf(in.Recruiting, orgRecruiting) {
		return nil, errBad("Recruiting is open, apply or closed.")
	}
	if in.Color == "" {
		in.Color = hubDefaultColor
	}
	if !reColor.MatchString(in.Color) {
		return nil, errBad("The colour should look like #35d0c0.")
	}
	if len(u.Orgs) >= maxOrgsPerUser {
		return nil, errLimit("A player can be in three orgs at most. Leave one first.")
	}
	if len(h.d.Orgs) >= maxOrgs {
		return nil, errLimit("This hub cannot hold more orgs.")
	}
	if e := h.orgNameTaken(name, tag, ""); e != nil {
		return nil, e
	}
	o := &hubOrg{ID: newID("o"), Name: name, Tag: tag, About: cleanBlock(in.About, 1000), Focus: focus, Recruiting: in.Recruiting,
		Color: strings.ToLower(in.Color), Owner: u.ID, Created: h.ms(), Ranks: defaultRanks(), RankSeq: 5}
	o.fix()
	o.Members[u.ID] = &orgMember{ID: u.ID, Rank: "r1", Joined: h.ms()}
	u.Orgs = append(u.Orgs, o.ID)
	delete(u.OrgInv, o.ID)
	h.d.Orgs[o.ID] = o
	return map[string]any{"orgId": o.ID}, nil
}

func opOrgSet(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID                                string
		Name, About, Recruiting, Color, Motd *string
		Focus                                *[]string
	}](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "manage")
	if e != nil {
		return nil, e
	}
	// Check everything first: a refused edit must not change half the org.
	next := *o
	if in.Name != nil {
		next.Name = cleanText(*in.Name, 40)
		if len([]rune(next.Name)) < 3 {
			return nil, errBad("An org name is 3 to 40 characters.")
		}
		if e := h.orgNameTaken(next.Name, "", o.ID); e != nil {
			return nil, e
		}
	}
	if in.Recruiting != nil {
		if !oneOf(*in.Recruiting, orgRecruiting) {
			return nil, errBad("Recruiting is open, apply or closed.")
		}
		next.Recruiting = *in.Recruiting
	}
	if in.Color != nil {
		if !reColor.MatchString(*in.Color) {
			return nil, errBad("The colour should look like #35d0c0.")
		}
		next.Color = strings.ToLower(*in.Color)
	}
	if in.Focus != nil {
		focus, e := cleanFocus(*in.Focus)
		if e != nil {
			return nil, e
		}
		next.Focus = focus
	}
	if in.About != nil {
		next.About = cleanBlock(*in.About, 1000)
	}
	if in.Motd != nil {
		next.Motd = cleanText(*in.Motd, 200)
	}
	o.Name, o.Recruiting, o.Color, o.Focus, o.About, o.Motd = next.Name, next.Recruiting, next.Color, next.Focus, next.About, next.Motd
	return okResult, nil
}

// org.ranks replaces the rank ladder.
func opOrgRanks(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID string
		Ranks []struct {
			ID, Name string
			Level    int
			Perms    map[string]bool
			Members  viewOnly
		}
	}](a)
	if e != nil {
		return nil, e
	}
	o, me, e := h.orgWith(u, in.OrgID, "manage")
	if e != nil {
		return nil, e
	}
	owner := o.Owner == u.ID
	myLevel := o.level(me)
	mine := o.perms(me)
	if len(in.Ranks) < 2 || len(in.Ranks) > maxOrgRanks {
		return nil, errBad("An org has between 2 and 12 ranks.")
	}
	top := o.top()
	names, levels, ids := map[string]bool{}, map[int]bool{}, map[string]bool{}
	next := make([]orgRank, 0, len(in.Ranks))
	seq := o.RankSeq
	topSeen := false
	for _, r := range in.Ranks {
		name := cleanText(r.Name, 24)
		if name == "" {
			return nil, errBad("Every rank needs a name.")
		}
		if names[strings.ToLower(name)] {
			return nil, errBad("Two ranks cannot share the name “" + name + "”.")
		}
		names[strings.ToLower(name)] = true
		if r.Level < 1 || r.Level > 100 {
			return nil, errBad("A rank's level is a number from 1 to 100.")
		}
		if levels[r.Level] {
			return nil, errBad("Two ranks cannot share the same level.")
		}
		levels[r.Level] = true
		perms := map[string]bool{}
		for _, p := range orgPerms {
			if r.Perms[p] {
				perms[p] = true
			}
		}
		old := o.rank(r.ID)
		if old != nil && ids[old.ID] {
			return nil, errBad("The same rank is listed twice.")
		}
		switch {
		case old != nil && old.ID == top.ID:
			topSeen = true
			if !owner && (name != old.Name || r.Level != old.Level) {
				return nil, errNo("Only the owner can change the top rank.")
			}
			perms = allPerms()
		case old != nil:
			same := name == old.Name && r.Level == old.Level && samePerms(perms, old.Perms)
			if !owner && old.Level >= myLevel && !same {
				return nil, errNo("You can only change ranks below your own.")
			}
			if !owner && old.Level < myLevel {
				if r.Level >= myLevel {
					return nil, errNo("You cannot raise a rank to your own level or above.")
				}
				for p := range perms {
					if !mine[p] && !old.Perms[p] {
						return nil, errNo("You cannot hand out a permission you do not hold yourself.")
					}
				}
			}
		default: // a new rank
			if !owner {
				if r.Level >= myLevel {
					return nil, errNo("New ranks must sit below your own.")
				}
				for p := range perms {
					if !mine[p] {
						return nil, errNo("You cannot hand out a permission you do not hold yourself.")
					}
				}
			}
		}
		nr := orgRank{Name: name, Level: r.Level, Perms: perms}
		if old != nil {
			nr.ID = old.ID
			ids[old.ID] = true
		} else {
			seq++
			nr.ID = "r" + strconv.Itoa(seq)
		}
		next = append(next, nr)
	}
	if !topSeen {
		return nil, errNo("The top rank cannot be removed.")
	}
	for _, r := range next {
		if r.ID != top.ID && r.Level >= levelIn(next, top.ID) {
			return nil, errBad("The top rank must stay above all others.")
		}
	}
	// Ranks that disappear must be empty, and below the editor.
	for _, old := range o.Ranks {
		if ids[old.ID] {
			continue
		}
		if !owner && old.Level >= myLevel {
			return nil, errNo("You can only remove ranks below your own.")
		}
		for _, m := range o.Members {
			if m.Rank == old.ID {
				return nil, errTaken("Move the members of “" + old.Name + "” to another rank before removing it.")
			}
		}
	}
	sort.Slice(next, func(i, j int) bool { return next[i].Level > next[j].Level })
	o.Ranks = next
	o.RankSeq = seq
	return okResult, nil
}

func samePerms(a, b map[string]bool) bool {
	for _, p := range orgPerms {
		if a[p] != b[p] {
			return false
		}
	}
	return true
}

func levelIn(ranks []orgRank, id string) int {
	for _, r := range ranks {
		if r.ID == id {
			return r.Level
		}
	}
	return 0
}

// orgCard is what anyone on the hub may see of an org.
func (h *hubService) orgCard(o *hubOrg, u *hubUser) map[string]any {
	c := map[string]any{
		"id": o.ID, "name": o.Name, "tag": o.Tag, "about": o.About, "focus": strList(o.Focus), "recruiting": o.Recruiting,
		"color": o.Color, "members": len(o.Members), "created": o.Created,
		"mine": o.Members[u.ID] != nil, "applied": o.Applied[u.ID] != nil,
	}
	_, invited := o.Invited[u.ID]
	c["invited"] = invited
	if owner := h.d.Users[o.Owner]; owner != nil {
		c["owner"] = owner.Handle
	}
	return c
}

func strList(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func opOrgSearch(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Q, Focus, Recruiting string }](a)
	if e != nil {
		return nil, e
	}
	q := strings.ToLower(cleanText(in.Q, 40))
	var hits []*hubOrg
	for _, o := range h.d.Orgs {
		if in.Focus != "" && !oneOf(in.Focus, o.Focus) {
			continue
		}
		if in.Recruiting != "" && o.Recruiting != in.Recruiting {
			continue
		}
		if q != "" && !strings.Contains(strings.ToLower(o.Name), q) && !strings.Contains(strings.ToLower(o.Tag), q) &&
			!strings.Contains(strings.ToLower(o.About), q) {
			continue
		}
		hits = append(hits, o)
	}
	sort.Slice(hits, func(i, j int) bool {
		if len(hits[i].Members) != len(hits[j].Members) {
			return len(hits[i].Members) > len(hits[j].Members)
		}
		return lessFold(hits[i].Name, hits[j].Name)
	})
	total := len(hits)
	if len(hits) > 50 {
		hits = hits[:50]
	}
	out := make([]map[string]any, 0, len(hits))
	for _, o := range hits {
		out = append(out, h.orgCard(o, u))
	}
	return map[string]any{"orgs": out, "total": total}, nil
}

func opOrgView(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID string }](a)
	if e != nil {
		return nil, e
	}
	o := h.d.Orgs[in.OrgID]
	if o == nil {
		return nil, errGone("That org is gone.")
	}
	c := h.orgCard(o, u)
	ranks := make([]string, 0, len(o.Ranks))
	for _, r := range o.Ranks {
		ranks = append(ranks, r.Name)
	}
	c["ranks"] = ranks
	nextOps := 0
	now := h.ms()
	for _, op := range o.Ops {
		if op.Start+int64(op.Minutes)*60_000 > now {
			nextOps++
		}
	}
	c["upcomingOps"] = nextOps
	return map[string]any{"org": c}, nil
}

// ---- joining and leaving ----------------------------------------------------------

func opOrgApply(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, Note string }](a)
	if e != nil {
		return nil, e
	}
	o := h.d.Orgs[in.OrgID]
	if o == nil {
		return nil, errGone("That org is gone.")
	}
	if o.Members[u.ID] != nil {
		return nil, errTaken("You are already a member.")
	}
	if o.Bans[u.ID] != nil {
		return nil, errNo("This org is not taking your application.")
	}
	_, invited := o.Invited[u.ID]
	if invited || o.Recruiting == "open" {
		if e := h.addMember(o, u); e != nil {
			return nil, e
		}
		h.notifyOrg(o, "members", u.ID, "org", u.Handle+" joined "+o.label()+".")
		return map[string]any{"joined": true}, nil
	}
	if o.Recruiting == "closed" {
		return nil, errNo("This org is not recruiting. Ask a member for an invite.")
	}
	if len(u.Orgs) >= maxOrgsPerUser {
		return nil, errLimit("A player can be in three orgs at most. Leave one first.")
	}
	if o.Applied[u.ID] != nil {
		o.Applied[u.ID].Note = cleanText(in.Note, 300)
		return map[string]any{"applied": true}, nil
	}
	if len(o.Applied) >= maxOrgWaiting {
		return nil, errLimit("This org has too many open applications right now.")
	}
	o.Applied[u.ID] = &orgApplication{Note: cleanText(in.Note, 300), At: h.ms()}
	h.notifyOrg(o, "members", "", "org-application", u.Handle+" applied to join "+o.label()+".")
	return map[string]any{"applied": true}, nil
}

func opOrgApplication(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID, UserID string
		Accept        bool
		Withdraw      bool
	}](a)
	if e != nil {
		return nil, e
	}
	if in.Withdraw { // an applicant taking their own application back
		o := h.d.Orgs[in.OrgID]
		if o == nil || o.Applied[u.ID] == nil {
			return nil, errGone("That application is gone.")
		}
		delete(o.Applied, u.ID)
		return okResult, nil
	}
	o, _, e := h.orgWith(u, in.OrgID, "members")
	if e != nil {
		return nil, e
	}
	t := h.d.Users[in.UserID]
	if t == nil || o.Applied[in.UserID] == nil {
		delete(o.Applied, in.UserID)
		return nil, errGone("That application is gone.")
	}
	if !in.Accept {
		delete(o.Applied, t.ID)
		h.notify(t, "org", "Your application to "+o.label()+" was declined.", o.ref())
		return okResult, nil
	}
	if len(t.Orgs) >= maxOrgsPerUser {
		return nil, errLimit(t.Handle + " is already in three orgs and has to leave one first.")
	}
	if e := h.addMember(o, t); e != nil {
		return nil, e
	}
	h.notify(t, "org", "You were accepted into "+o.label()+".", o.ref())
	return okResult, nil
}

func opOrgInvite(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, Handle, UserID string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "members")
	if e != nil {
		return nil, e
	}
	var t *hubUser
	if in.UserID != "" {
		t = h.d.Users[in.UserID]
	} else {
		t = h.userByHandle(in.Handle)
	}
	if t == nil || blockedEither(u, t) {
		return nil, errGone("No player with that handle is on this hub.")
	}
	if o.Members[t.ID] != nil {
		return nil, errTaken(t.Handle + " is already a member.")
	}
	if o.Bans[t.ID] != nil {
		return nil, errNo(t.Handle + " is banned from this org. Lift the ban first.")
	}
	if o.Applied[t.ID] != nil { // they already asked: this is a yes
		if e := h.addMember(o, t); e != nil {
			return nil, e
		}
		h.notify(t, "org", "You were accepted into "+o.label()+".", o.ref())
		return map[string]any{"joined": true}, nil
	}
	if _, ok := o.Invited[t.ID]; ok {
		return nil, errTaken(t.Handle + " already has an invite.")
	}
	if len(o.Invited) >= maxOrgWaiting {
		return nil, errLimit("Too many open invites. Wait for some answers first.")
	}
	if len(t.OrgInv) >= maxInvitesEach {
		return nil, errLimit(t.Handle + " has too many open invites right now.")
	}
	inv := hubInvite{From: u.ID, At: h.ms()}
	o.Invited[t.ID] = inv
	t.OrgInv[o.ID] = inv
	h.notify(t, "org-invite", u.Handle+" invited you to join "+o.label()+".", o.ref())
	return map[string]any{"invited": true}, nil
}

func opOrgUninvite(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, UserID string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "members")
	if e != nil {
		return nil, e
	}
	if _, ok := o.Invited[in.UserID]; !ok {
		return nil, errGone("That invite is gone.")
	}
	delete(o.Invited, in.UserID)
	if t := h.d.Users[in.UserID]; t != nil {
		delete(t.OrgInv, o.ID)
	}
	return okResult, nil
}

func opOrgInviteAnswer(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID  string
		Accept bool
	}](a)
	if e != nil {
		return nil, e
	}
	o := h.d.Orgs[in.OrgID]
	if o == nil {
		delete(u.OrgInv, in.OrgID)
		return nil, errGone("That org is gone.")
	}
	if _, ok := o.Invited[u.ID]; !ok {
		delete(u.OrgInv, o.ID)
		return nil, errGone("That invite is gone.")
	}
	if !in.Accept {
		delete(o.Invited, u.ID)
		delete(u.OrgInv, o.ID)
		return okResult, nil
	}
	if e := h.addMember(o, u); e != nil {
		return nil, e
	}
	h.notifyOrg(o, "members", u.ID, "org", u.Handle+" joined "+o.label()+".")
	return map[string]any{"joined": true}, nil
}

func opOrgLeave(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgFor(u, in.OrgID)
	if e != nil {
		return nil, e
	}
	if o.Owner == u.ID {
		if len(o.Members) > 1 {
			return nil, errNo("You own this org. Hand it to another member first, or disband it.")
		}
		h.removeOrg(o, "")
		return map[string]any{"disbanded": true}, nil
	}
	h.dropMember(o, u)
	return okResult, nil
}

// below finds a member the player may act on: someone ranked under them.
func (h *hubService) below(o *hubOrg, me *orgMember, userID string) (*hubUser, *orgMember, *hubErr) {
	t := h.d.Users[userID]
	m := o.Members[userID]
	if t == nil || m == nil {
		return nil, nil, errGone("That player is not a member.")
	}
	if m.ID == me.ID {
		return nil, nil, errBad("You cannot do that to yourself.")
	}
	if m.ID == o.Owner || o.level(m) >= o.level(me) {
		return nil, nil, errNo("You can only do that to members ranked below you.")
	}
	return t, m, nil
}

func opOrgKick(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, UserID string }](a)
	if e != nil {
		return nil, e
	}
	o, me, e := h.orgWith(u, in.OrgID, "members")
	if e != nil {
		return nil, e
	}
	t, _, e := h.below(o, me, in.UserID)
	if e != nil {
		return nil, e
	}
	h.dropMember(o, t)
	h.notify(t, "org", "You were removed from "+o.label()+".", nil)
	return okResult, nil
}

func opOrgBan(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID, UserID, Reason string
		On                    bool
	}](a)
	if e != nil {
		return nil, e
	}
	o, me, e := h.orgWith(u, in.OrgID, "members")
	if e != nil {
		return nil, e
	}
	if !in.On {
		if o.Bans[in.UserID] == nil {
			return nil, errGone("That player is not banned.")
		}
		delete(o.Bans, in.UserID)
		return okResult, nil
	}
	t := h.d.Users[in.UserID]
	if t == nil {
		return nil, errGone("That player is not on this hub.")
	}
	if t.ID == u.ID {
		return nil, errBad("You cannot do that to yourself.")
	}
	if len(o.Bans) >= maxOrgBans && o.Bans[t.ID] == nil {
		return nil, errLimit("The ban list is full. Lift an old ban first.")
	}
	if o.Members[t.ID] != nil {
		if _, _, e := h.below(o, me, t.ID); e != nil {
			return nil, e
		}
		h.dropMember(o, t)
		h.notify(t, "org", "You were removed from "+o.label()+".", nil)
	}
	delete(o.Applied, t.ID)
	if _, ok := o.Invited[t.ID]; ok {
		delete(o.Invited, t.ID)
		delete(t.OrgInv, o.ID)
	}
	o.Bans[t.ID] = &orgBan{Handle: t.Handle, Reason: cleanText(in.Reason, 120), By: u.ID, At: h.ms()}
	return okResult, nil
}

func opOrgRank(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, UserID, RankID string }](a)
	if e != nil {
		return nil, e
	}
	o, me, e := h.orgWith(u, in.OrgID, "members")
	if e != nil {
		return nil, e
	}
	t, m, e := h.below(o, me, in.UserID)
	if e != nil {
		return nil, e
	}
	r := o.rank(in.RankID)
	if r == nil {
		return nil, errGone("That rank does not exist.")
	}
	if r.Level >= o.level(me) {
		return nil, errNo("You can only hand out ranks below your own.")
	}
	if m.Rank == r.ID {
		return okResult, nil
	}
	m.Rank = r.ID
	h.notify(t, "org", "Your rank in "+o.label()+" is now "+r.Name+".", o.ref())
	return okResult, nil
}

func opOrgTransfer(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, UserID string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgFor(u, in.OrgID)
	if e != nil {
		return nil, e
	}
	if o.Owner != u.ID {
		return nil, errNo("Only the owner can hand the org over.")
	}
	t := h.d.Users[in.UserID]
	m := o.Members[in.UserID]
	if t == nil || m == nil || t.ID == u.ID {
		return nil, errGone("That player is not a member.")
	}
	o.handOver(m)
	h.notify(t, "org", "You now own "+o.label()+".", o.ref())
	return okResult, nil
}

func opOrgDisband(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, ConfirmTag string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgFor(u, in.OrgID)
	if e != nil {
		return nil, e
	}
	if o.Owner != u.ID {
		return nil, errNo("Only the owner can disband the org.")
	}
	if !strings.EqualFold(strings.TrimSpace(in.ConfirmTag), o.Tag) {
		return nil, errBad("Type the org's tag (" + o.Tag + ") to confirm.")
	}
	h.removeOrg(o, o.label()+" was disbanded.")
	return okResult, nil
}

func opOrgMember(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID, UserID string
		Roles         *[]string
		Note          *string
	}](a)
	if e != nil {
		return nil, e
	}
	o, me, e := h.orgFor(u, in.OrgID)
	if e != nil {
		return nil, e
	}
	m := me
	if in.UserID != "" && in.UserID != u.ID {
		if !o.can(me, "members") {
			return nil, errNo("Your rank in " + o.Name + " does not allow that.")
		}
		if _, m, e = h.below(o, me, in.UserID); e != nil {
			return nil, e
		}
	}
	if in.Roles != nil {
		var roles []string
		for _, r := range *in.Roles {
			r = cleanText(r, 24)
			if r == "" || oneOf(r, roles) {
				continue
			}
			roles = append(roles, r)
		}
		if len(roles) > 4 {
			return nil, errBad("Pick up to four roles.")
		}
		m.Roles = roles
	}
	if in.Note != nil {
		m.Note = cleanText(*in.Note, 120)
	}
	return okResult, nil
}

// ---- announcements ---------------------------------------------------------------

func opOrgPost(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID, ID, Title, Text string
		Pin                    bool
		By, At                 viewOnly
	}](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "announce")
	if e != nil {
		return nil, e
	}
	title := cleanText(in.Title, 80)
	if title == "" {
		return nil, errBad("Give the announcement a title.")
	}
	text := cleanBlock(in.Text, 2000)
	if in.ID != "" {
		for _, p := range o.Posts {
			if p.ID == in.ID {
				p.Title, p.Text, p.Pin = title, text, in.Pin
				return map[string]any{"id": p.ID}, nil
			}
		}
		return nil, errGone("That announcement is gone.")
	}
	p := &orgPost{ID: newID("n"), By: u.ID, Title: title, Text: text, Pin: in.Pin, At: h.ms()}
	o.Posts = append(o.Posts, p)
	for len(o.Posts) > maxOrgPosts { // drop the oldest one that is not pinned
		drop := 0
		for i, x := range o.Posts {
			if !x.Pin {
				drop = i
				break
			}
		}
		o.Posts = append(o.Posts[:drop], o.Posts[drop+1:]...)
	}
	h.notifyOrg(o, "", u.ID, "org-post", "New announcement in "+o.label()+": "+title)
	return map[string]any{"id": p.ID}, nil
}

func opOrgUnpost(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, ID string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "announce")
	if e != nil {
		return nil, e
	}
	for i, p := range o.Posts {
		if p.ID == in.ID {
			o.Posts = append(o.Posts[:i], o.Posts[i+1:]...)
			return okResult, nil
		}
	}
	return nil, errGone("That announcement is gone.")
}

// ---- operations calendar -----------------------------------------------------------

func opOrgOp(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID string
		Op    struct {
			ID, Title, Kind, Place, Brief string
			Start                         int64
			Minutes                       int
			Slots                         []struct {
				Role  string
				Count int
				Taken viewOnly
			}
			By, Rsvps, My, Yes, Maybe, No viewOnly
		}
	}](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "ops")
	if e != nil {
		return nil, e
	}
	title := cleanText(in.Op.Title, 80)
	if title == "" {
		return nil, errBad("Give the operation a title.")
	}
	now := h.ms()
	const year = int64(365 * 24 * 3600 * 1000)
	if in.Op.Start < now-year || in.Op.Start > now+2*year {
		return nil, errBad("Pick a start time within the next two years.")
	}
	if in.Op.Minutes == 0 {
		in.Op.Minutes = 120
	}
	if in.Op.Minutes < 10 || in.Op.Minutes > 24*60 {
		return nil, errBad("An operation lasts between 10 minutes and 24 hours.")
	}
	if len(in.Op.Slots) > 12 {
		return nil, errBad("An operation can have up to 12 kinds of slots.")
	}
	var slots []opSlot
	for _, s := range in.Op.Slots {
		role := cleanText(s.Role, 24)
		if role == "" {
			continue
		}
		for _, x := range slots {
			if strings.EqualFold(x.Role, role) {
				return nil, errBad("The slot “" + role + "” is listed twice.")
			}
		}
		slots = append(slots, opSlot{Role: role, Count: clampInt(s.Count, 1, 100)})
	}
	if in.Op.ID != "" {
		for _, op := range o.Ops {
			if op.ID != in.Op.ID {
				continue
			}
			moved := op.Start != in.Op.Start
			op.Title, op.Kind, op.Place, op.Brief = title, cleanText(in.Op.Kind, 24), cleanText(in.Op.Place, 60), cleanBlock(in.Op.Brief, 1500)
			op.Start, op.Minutes, op.Slots = in.Op.Start, in.Op.Minutes, slots
			for id, r := range op.RSVP { // a role that no longer exists is cleared
				if r.Role != "" && !hasSlot(slots, r.Role) {
					r.Role = ""
				}
				if moved && id != u.ID && r.Answer != "no" {
					h.notify(h.d.Users[id], "org-op", "“"+title+"” in "+o.label()+" was moved to a new time.", map[string]string{"type": "op", "id": op.ID, "org": o.ID})
				}
			}
			return map[string]any{"id": op.ID}, nil
		}
		return nil, errGone("That operation is gone.")
	}
	if len(o.Ops) >= maxOrgOps {
		return nil, errLimit("The calendar is full. Remove old operations first.")
	}
	op := &orgOp{ID: newID("e"), By: u.ID, Title: title, Kind: cleanText(in.Op.Kind, 24), Start: in.Op.Start, Minutes: in.Op.Minutes,
		Place: cleanText(in.Op.Place, 60), Brief: cleanBlock(in.Op.Brief, 1500), Slots: slots, RSVP: map[string]*opRSVP{}, Created: now}
	o.Ops = append(o.Ops, op)
	for _, id := range sortedKeys(o.Members) {
		if id != u.ID {
			h.notify(h.d.Users[id], "org-op", "New operation in "+o.label()+": "+title, map[string]string{"type": "op", "id": op.ID, "org": o.ID})
		}
	}
	return map[string]any{"id": op.ID}, nil
}

func hasSlot(slots []opSlot, role string) bool {
	for _, s := range slots {
		if strings.EqualFold(s.Role, role) {
			return true
		}
	}
	return false
}

func (o *hubOrg) op(id string) *orgOp {
	for _, op := range o.Ops {
		if op.ID == id {
			return op
		}
	}
	return nil
}

func opOrgOpRemove(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, ID string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "ops")
	if e != nil {
		return nil, e
	}
	op := o.op(in.ID)
	if op == nil {
		return nil, errGone("That operation is gone.")
	}
	if op.Start+int64(op.Minutes)*60_000 > h.ms() {
		for id, r := range op.RSVP {
			if id != u.ID && r.Answer != "no" {
				h.notify(h.d.Users[id], "org-op", "“"+op.Title+"” in "+o.label()+" was cancelled.", o.ref())
			}
		}
	}
	keep := o.Ops[:0]
	for _, x := range o.Ops {
		if x != op {
			keep = append(keep, x)
		}
	}
	o.Ops = keep
	return okResult, nil
}

func opOrgRsvp(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, OpID, Answer, Role string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgFor(u, in.OrgID)
	if e != nil {
		return nil, e
	}
	op := o.op(in.OpID)
	if op == nil {
		return nil, errGone("That operation is gone.")
	}
	if in.Answer == "none" {
		delete(op.RSVP, u.ID)
		return okResult, nil
	}
	if !oneOf(in.Answer, []string{"yes", "maybe", "no"}) {
		return nil, errBad("Answer with yes, maybe, no or none.")
	}
	role := ""
	if in.Role != "" && in.Answer != "no" {
		for _, s := range op.Slots {
			if strings.EqualFold(s.Role, strings.TrimSpace(in.Role)) {
				role = s.Role
				if in.Answer == "yes" {
					taken := 0
					for id, r := range op.RSVP {
						if id != u.ID && r.Answer == "yes" && r.Role == s.Role {
							taken++
						}
					}
					if taken >= s.Count {
						return nil, errLimit("That slot is full. Pick another one or answer maybe.")
					}
				}
			}
		}
		if role == "" {
			return nil, errBad("That slot does not exist in this operation.")
		}
	}
	if op.RSVP == nil {
		op.RSVP = map[string]*opRSVP{}
	}
	op.RSVP[u.ID] = &opRSVP{Answer: in.Answer, Role: role, At: h.ms()}
	return okResult, nil
}

// ---- diplomacy -----------------------------------------------------------------

func opOrgStance(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, OtherID, Stance, Note string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "diplomacy")
	if e != nil {
		return nil, e
	}
	other := h.d.Orgs[in.OtherID]
	if other == nil || other.ID == o.ID {
		return nil, errGone("That org is not on this hub.")
	}
	if in.Stance == "none" {
		delete(o.Stances, other.ID)
		return okResult, nil
	}
	if !oneOf(in.Stance, orgStances) {
		return nil, errBad("A stance is ally, friendly, neutral, unfriendly, hostile or none.")
	}
	old := o.Stances[other.ID]
	if old == nil && len(o.Stances) >= maxOrgStances {
		return nil, errLimit("The diplomacy list is full.")
	}
	o.Stances[other.ID] = &orgStance{Stance: in.Stance, Note: cleanText(in.Note, 200), By: u.ID, At: h.ms()}
	if old == nil || old.Stance != in.Stance {
		h.notifyOrg(other, "diplomacy", "", "org-diplomacy", o.label()+" now lists your org "+other.label()+" as "+in.Stance+".")
	}
	return okResult, nil
}

// ---- ledger --------------------------------------------------------------------

func opOrgLedger(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		OrgID string
		Entry struct {
			Kind, What, Who string
			Amount          int64
		}
	}](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "ledger")
	if e != nil {
		return nil, e
	}
	if in.Entry.Kind != "in" && in.Entry.Kind != "out" {
		return nil, errBad("A ledger line is money in or money out.")
	}
	if in.Entry.Amount < 1 || in.Entry.Amount > 1_000_000_000_000 {
		return nil, errBad("The amount should be a whole number above zero.")
	}
	line := &orgLedgerLine{ID: newID("l"), Kind: in.Entry.Kind, Amount: in.Entry.Amount, What: cleanText(in.Entry.What, 80),
		Who: cleanText(in.Entry.Who, 40), By: u.ID, At: h.ms()}
	o.Ledger = append(o.Ledger, line)
	for len(o.Ledger) > maxOrgLedger { // old lines fold into the carried-over balance
		old := o.Ledger[0]
		o.LedgerBase += old.signed()
		o.Ledger = o.Ledger[1:]
	}
	return map[string]any{"id": line.ID, "balance": o.balance()}, nil
}

func (l *orgLedgerLine) signed() int64 {
	if l.Kind == "out" {
		return -l.Amount
	}
	return l.Amount
}

func (o *hubOrg) balance() int64 {
	sum := o.LedgerBase
	for _, l := range o.Ledger {
		sum += l.signed()
	}
	return sum
}

func opOrgLedgerRemove(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ OrgID, ID string }](a)
	if e != nil {
		return nil, e
	}
	o, _, e := h.orgWith(u, in.OrgID, "ledger")
	if e != nil {
		return nil, e
	}
	for i, l := range o.Ledger {
		if l.ID == in.ID {
			o.Ledger = append(o.Ledger[:i], o.Ledger[i+1:]...)
			return map[string]any{"balance": o.balance()}, nil
		}
	}
	return nil, errGone("That ledger line is gone.")
}
