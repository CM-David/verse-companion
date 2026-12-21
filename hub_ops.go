package main

// What players can do on a hub: profile, friends, parties, help beacons, the
// group finder, notices and hub administration. Org operations are in
// hub_orgs.go. Every function runs with the hub locked and checks on the
// server that the player is allowed to do what they ask.

import (
	"encoding/json"
	"sort"
	"strings"
)

type opFunc func(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr)

var hubOps map[string]opFunc

// Operations that only read. They do not wake other players.
var hubReadOps = map[string]bool{"user.find": true, "org.search": true, "org.view": true, "admin.users": true}

// Operations that only take things away, or that the admin needs to make
// room. They are the ones that still work on a hub that is out of space.
var hubFreeingOps = map[string]bool{
	"me.delete": true, "friend.remove": true, "party.decline": true, "party.leave": true, "party.kick": true,
	"beacon.close": true, "lfg.close": true, "notice.read": true, "notice.clear": true,
	"admin.set": true, "admin.code": true, "admin.remove": true,
	"org.uninvite": true, "org.leave": true, "org.kick": true, "org.disband": true,
	"org.unpost": true, "org.opRemove": true, "org.ledgerRemove": true,
}

func init() {
	hubOps = map[string]opFunc{
		"me.set": opMeSet, "me.ships": opMeShips, "me.rename": opMeRename, "me.delete": opMeDelete,
		"user.find":  opUserFind,
		"friend.add": opFriendAdd, "friend.answer": opFriendAnswer, "friend.remove": opFriendRemove,
		"block.set":    opBlockSet,
		"party.create": opPartyCreate, "party.invite": opPartyInvite, "party.join": opPartyJoin,
		"party.decline": opPartyDecline, "party.leave": opPartyLeave, "party.kick": opPartyKick,
		"party.lead": opPartyLead, "party.set": opPartySet, "party.me": opPartyMe,
		"party.member": opPartyMember, "party.ready": opPartyReady, "party.say": opPartySay,
		"beacon.post": opBeaconPost, "beacon.respond": opBeaconRespond, "beacon.close": opBeaconClose,
		"lfg.post": opLfgPost, "lfg.ask": opLfgAsk, "lfg.answer": opLfgAnswer, "lfg.close": opLfgClose,
		"notice.read": opNoticeRead, "notice.clear": opNoticeClear,
		"admin.set": opAdminSet, "admin.code": opAdminCode, "admin.users": opAdminUsers, "admin.remove": opAdminRemove,

		"org.create": opOrgCreate, "org.set": opOrgSet, "org.ranks": opOrgRanks,
		"org.search": opOrgSearch, "org.view": opOrgView,
		"org.apply": opOrgApply, "org.application": opOrgApplication,
		"org.invite": opOrgInvite, "org.uninvite": opOrgUninvite, "org.inviteAnswer": opOrgInviteAnswer,
		"org.leave": opOrgLeave, "org.kick": opOrgKick, "org.ban": opOrgBan, "org.rank": opOrgRank,
		"org.transfer": opOrgTransfer, "org.disband": opOrgDisband, "org.member": opOrgMember,
		"org.post": opOrgPost, "org.unpost": opOrgUnpost,
		"org.op": opOrgOp, "org.opRemove": opOrgOpRemove, "org.rsvp": opOrgRsvp,
		"org.stance": opOrgStance, "org.ledger": opOrgLedger, "org.ledgerRemove": opOrgLedgerRemove,
	}
}

// Do runs one operation for a player.
func (h *hubService) Do(uid, op string, args json.RawMessage) (any, *hubErr) {
	fn := hubOps[op]
	if fn == nil {
		return nil, errBad("This hub does not know how to do “" + cleanText(op, 40) + "”. It may be an older version.")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	u := h.d.Users[uid]
	if u == nil {
		return nil, errNoAccount
	}
	if h.opLimit != nil {
		if ok, wait := h.opLimit.take(uid); !ok {
			return nil, &hubErr{Code: "rate", Msg: "That is a lot of taps at once. Wait a moment and try again.", Wait: waitSecs(wait)}
		}
	}
	if h.full && !hubReadOps[op] && !hubFreeingOps[op] {
		return nil, errLimit("This hub is out of space. Ask the person who runs it to clear out old things.")
	}
	r, e := fn(h, u, args)
	if e != nil {
		return nil, e
	}
	if !hubReadOps[op] {
		h.bump()
		if h.demo != nil && !u.Bot {
			h.demoReact(u, op, args, r)
		}
	}
	if r == nil {
		r = map[string]any{}
	}
	return r, nil
}

// arg reads an operation's arguments. Arguments the operation does not have
// are refused rather than ignored, so a misspelt name cannot pass unnoticed.
func arg[T any](a json.RawMessage) (T, *hubErr) {
	var v T
	if len(a) == 0 || string(a) == "null" {
		return v, nil
	}
	if !strictJSON(a, &v) {
		var zero T
		return zero, errBad("The request was not understood.")
	}
	return v, nil
}

var okResult = map[string]any{}

func blockedEither(a, b *hubUser) bool {
	return a.Blocked[b.ID] != 0 || b.Blocked[a.ID] != 0
}

func (h *hubService) shareOrg(a, b *hubUser) bool {
	for _, o := range a.Orgs {
		if b.inOrg(o) {
			return true
		}
	}
	return false
}

// ---- profile -----------------------------------------------------------------

var hubStatuses = []string{"online", "busy", "away", "hidden"}

func opMeSet(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		Display, Status, Activity, Place, Ship, Bio *string
		Open                                        *bool
	}](a)
	if e != nil {
		return nil, e
	}
	if in.Status != nil {
		if !oneOf(*in.Status, hubStatuses) {
			return nil, errBad("Status is one of: online, busy, away, hidden.")
		}
		u.Status = *in.Status
	}
	if in.Display != nil {
		u.Display = cleanText(*in.Display, 40)
	}
	if in.Activity != nil {
		u.Activity = cleanText(*in.Activity, 60)
	}
	if in.Place != nil {
		u.Place = cleanText(*in.Place, 60)
	}
	if in.Ship != nil {
		u.Ship = cleanText(*in.Ship, 40)
	}
	if in.Bio != nil {
		u.Bio = cleanBlock(*in.Bio, 300)
	}
	if in.Open != nil {
		u.Open = *in.Open
	}
	return okResult, nil
}

func opMeShips(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Ships []string }](a)
	if e != nil {
		return nil, e
	}
	if len(in.Ships) > 4*maxShips {
		return nil, errLimit("You can list up to 60 ships.")
	}
	var out []string
	seen := map[string]bool{}
	for _, s := range in.Ships {
		s = cleanText(s, 40)
		k := strings.ToLower(s)
		if s == "" || seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, s)
	}
	if len(out) > maxShips {
		return nil, errLimit("You can list up to 60 ships.")
	}
	u.Ships = out
	return map[string]any{"count": len(out)}, nil
}

func opMeRename(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Handle string }](a)
	if e != nil {
		return nil, e
	}
	handle, e := checkHandle(in.Handle)
	if e != nil {
		return nil, e
	}
	if id, taken := h.byHandle[strings.ToLower(handle)]; taken && id != u.ID {
		return nil, errTaken("That handle is taken on this hub. Try another one.")
	}
	// On a hub-only server one handle names the admin. It is not for the taking.
	if h.adminHandle != "" && strings.EqualFold(h.adminHandle, handle) && !h.isAdmin(u) {
		return nil, errTaken("That handle is taken on this hub. Try another one.")
	}
	delete(h.byHandle, strings.ToLower(u.Handle))
	u.Handle = handle
	h.byHandle[strings.ToLower(handle)] = u.ID
	return map[string]any{"handle": handle}, nil
}

func opMeDelete(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Confirm bool }](a)
	if e != nil {
		return nil, e
	}
	if !in.Confirm {
		return nil, errBad("Deleting the account needs a clear yes.")
	}
	h.removeUser(u)
	return okResult, nil
}

// removeUser takes an account and everything that hangs on it off the hub.
func (h *hubService) removeUser(u *hubUser) {
	for id := range u.Friends {
		if f := h.d.Users[id]; f != nil {
			delete(f.Friends, u.ID)
		}
	}
	for _, x := range h.d.Users {
		delete(x.ReqIn, u.ID)
		delete(x.ReqOut, u.ID)
		delete(x.Blocked, u.ID)
	}
	if p := h.partyOf(u); p != nil {
		h.leaveParty(p, u, "left")
	}
	for pid := range u.PartyInv {
		if p := h.d.Parties[pid]; p != nil {
			delete(p.Invited, u.ID)
		}
	}
	for _, p := range h.d.Parties {
		if r := p.Ready; r != nil {
			delete(r.Answers, u.ID)
		}
	}
	keepB := h.d.Beacons[:0]
	for _, b := range h.d.Beacons {
		if b.By == u.ID {
			continue
		}
		delete(b.Replies, u.ID)
		keepB = append(keepB, b)
	}
	h.d.Beacons = keepB
	keepL := h.d.LFG[:0]
	for _, l := range h.d.LFG {
		if l.By == u.ID {
			continue
		}
		delete(l.Asks, u.ID)
		keepL = append(keepL, l)
	}
	h.d.LFG = keepL
	for _, oid := range append([]string(nil), u.Orgs...) {
		o := h.d.Orgs[oid]
		if o == nil {
			continue
		}
		if o.Owner == u.ID {
			if next := o.heir(h); next != nil {
				o.handOver(next)
			} else {
				h.removeOrg(o, "")
				continue
			}
		}
		h.dropMember(o, u)
	}
	for _, o := range h.d.Orgs {
		delete(o.Applied, u.ID)
		delete(o.Invited, u.ID)
		delete(o.Bans, u.ID)
	}
	if h.d.Admin == u.ID {
		h.d.Admin = ""
	}
	delete(h.byHandle, strings.ToLower(u.Handle))
	delete(h.d.Users, u.ID)
	delete(h.seen, u.ID)
	delete(h.onl, u.ID)
}

// ---- people ------------------------------------------------------------------

func opUserFind(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Q string }](a)
	if e != nil {
		return nil, e
	}
	q := strings.ToLower(cleanText(in.Q, 24))
	if len(q) < 2 {
		return nil, errBad("Type at least two letters.")
	}
	var hits []*hubUser
	for _, x := range h.d.Users {
		if x.ID == u.ID || blockedEither(u, x) {
			continue
		}
		if strings.HasPrefix(strings.ToLower(x.Handle), q) || (x.Display != "" && strings.HasPrefix(strings.ToLower(x.Display), q)) {
			hits = append(hits, x)
		}
	}
	sort.Slice(hits, func(i, j int) bool { return lessFold(hits[i].Handle, hits[j].Handle) })
	if len(hits) > 20 {
		hits = hits[:20]
	}
	out := make([]map[string]any, 0, len(hits))
	for _, x := range hits {
		out = append(out, map[string]any{
			"id": x.ID, "handle": x.Handle, "display": x.Display,
			"friend": u.Friends[x.ID] != 0, "asked": u.ReqOut[x.ID] != 0, "asksMe": u.ReqIn[x.ID] != 0,
		})
	}
	return map[string]any{"users": out}, nil
}

func (h *hubService) makeFriends(a, b *hubUser) *hubErr {
	if len(a.Friends) >= maxFriends {
		return errLimit("Your friends list is full.")
	}
	if len(b.Friends) >= maxFriends {
		return errLimit("Their friends list is full.")
	}
	now := h.ms()
	delete(a.ReqIn, b.ID)
	delete(a.ReqOut, b.ID)
	delete(b.ReqIn, a.ID)
	delete(b.ReqOut, a.ID)
	a.Friends[b.ID] = now
	b.Friends[a.ID] = now
	return nil
}

func opFriendAdd(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Handle, ID string }](a)
	if e != nil {
		return nil, e
	}
	var t *hubUser
	if in.ID != "" {
		t = h.d.Users[in.ID]
	} else {
		t = h.userByHandle(in.Handle)
	}
	if t != nil && t.ID == u.ID {
		return nil, errBad("That is you.")
	}
	if t != nil && u.Blocked[t.ID] != 0 {
		return nil, errNo("You have blocked this player. Unblock them first.")
	}
	if t == nil || t.Blocked[u.ID] != 0 {
		return nil, errGone("No player with that handle is on this hub.")
	}
	if u.Friends[t.ID] != 0 {
		return nil, errTaken("You are already friends.")
	}
	if u.ReqIn[t.ID] != 0 { // they asked first: this is a yes
		if e := h.makeFriends(u, t); e != nil {
			return nil, e
		}
		h.notify(t, "friend", u.Handle+" accepted your friend request.", map[string]string{"type": "friend", "id": u.ID})
		return map[string]any{"friends": true}, nil
	}
	if u.ReqOut[t.ID] != 0 {
		return nil, errTaken("You already asked. Waiting for their answer.")
	}
	if len(u.ReqOut) >= maxOpenRequests {
		return nil, errLimit("You have too many open friend requests. Cancel some first.")
	}
	if len(t.ReqIn) >= 2*maxOpenRequests {
		return nil, errLimit("They have too many open requests right now.")
	}
	now := h.ms()
	u.ReqOut[t.ID] = now
	t.ReqIn[u.ID] = now
	h.notify(t, "friend-request", u.Handle+" wants to be your friend.", map[string]string{"type": "friend", "id": u.ID})
	return map[string]any{"requested": true}, nil
}

func opFriendAnswer(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		ID     string
		Accept bool
	}](a)
	if e != nil {
		return nil, e
	}
	t := h.d.Users[in.ID]
	if t == nil || u.ReqIn[in.ID] == 0 {
		delete(u.ReqIn, in.ID)
		return nil, errGone("That friend request is gone.")
	}
	if !in.Accept {
		delete(u.ReqIn, t.ID)
		delete(t.ReqOut, u.ID)
		return okResult, nil
	}
	if e := h.makeFriends(u, t); e != nil {
		return nil, e
	}
	h.notify(t, "friend", u.Handle+" accepted your friend request.", map[string]string{"type": "friend", "id": u.ID})
	return map[string]any{"friends": true}, nil
}

// friend.remove ends a friendship, or takes back a request you sent.
func opFriendRemove(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID string }](a)
	if e != nil {
		return nil, e
	}
	if u.Friends[in.ID] == 0 && u.ReqOut[in.ID] == 0 {
		return nil, errGone("They are not on your friends list.")
	}
	delete(u.Friends, in.ID)
	delete(u.ReqOut, in.ID)
	if t := h.d.Users[in.ID]; t != nil {
		delete(t.Friends, u.ID)
		delete(t.ReqIn, u.ID)
	}
	return okResult, nil
}

func opBlockSet(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		ID string
		On bool
	}](a)
	if e != nil {
		return nil, e
	}
	if !in.On {
		delete(u.Blocked, in.ID)
		return okResult, nil
	}
	t := h.d.Users[in.ID]
	if t == nil || t.ID == u.ID {
		return nil, errGone("That player is not on this hub.")
	}
	if len(u.Blocked) >= maxBlocked {
		return nil, errLimit("Your block list is full.")
	}
	u.Blocked[t.ID] = h.ms()
	delete(u.Friends, t.ID)
	delete(t.Friends, u.ID)
	delete(u.ReqIn, t.ID)
	delete(u.ReqOut, t.ID)
	delete(t.ReqIn, u.ID)
	delete(t.ReqOut, u.ID)
	// Party invites between the two go away as well.
	for pid, inv := range u.PartyInv {
		if inv.From == t.ID {
			delete(u.PartyInv, pid)
			if p := h.d.Parties[pid]; p != nil {
				delete(p.Invited, u.ID)
			}
		}
	}
	for pid, inv := range t.PartyInv {
		if inv.From == u.ID {
			delete(t.PartyInv, pid)
			if p := h.d.Parties[pid]; p != nil {
				delete(p.Invited, t.ID)
			}
		}
	}
	return okResult, nil
}

// ---- party -------------------------------------------------------------------

func (h *hubService) partyOf(u *hubUser) *hubParty {
	if u.Party == "" {
		return nil
	}
	p := h.d.Parties[u.Party]
	if p == nil || p.member(u.ID) == nil {
		u.Party = ""
		return nil
	}
	return p
}

func (h *hubService) partySay(p *hubParty, from *hubUser, text, kind string) {
	p.ChatSeq++
	m := partyMsg{ID: p.ChatSeq, Text: text, At: h.ms(), Kind: kind}
	if from != nil {
		m.From, m.Handle = from.ID, from.Handle
	}
	p.Chat = append(p.Chat, m)
	if len(p.Chat) > maxPartyChat {
		p.Chat = p.Chat[len(p.Chat)-maxPartyChat:]
	}
}

func (h *hubService) newParty(u *hubUser, name string) *hubParty {
	name = cleanText(name, 40)
	if name == "" {
		name = u.Handle + "'s party"
	}
	p := &hubParty{ID: newID("p"), Name: name, Leader: u.ID, Created: h.ms(), Invited: map[string]hubInvite{}, touched: h.now()}
	for {
		p.Code = newCode(6)
		if h.partyByCode(p.Code) == nil {
			break
		}
	}
	p.Members = []*partyMember{{ID: u.ID, Joined: h.ms()}}
	h.d.Parties[p.ID] = p
	u.Party = p.ID
	return p
}

func (h *hubService) partyByCode(code string) *hubParty {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil
	}
	for _, p := range h.d.Parties {
		if p.Code == code {
			return p
		}
	}
	return nil
}

func (h *hubService) joinParty(p *hubParty, u *hubUser) *hubErr {
	if len(p.Members) >= maxPartySize {
		return errLimit("That party is full.")
	}
	p.Members = append(p.Members, &partyMember{ID: u.ID, Joined: h.ms()})
	u.Party = p.ID
	delete(p.Invited, u.ID)
	delete(u.PartyInv, p.ID)
	p.touched = h.now()
	h.partySay(p, nil, u.Handle+" joined.", "sys")
	return nil
}

// leaveParty takes a member out. An empty party is removed; when the leader
// goes, the member who has been in the party longest takes over.
func (h *hubService) leaveParty(p *hubParty, u *hubUser, verb string) {
	keep := p.Members[:0]
	for _, m := range p.Members {
		if m.ID != u.ID {
			keep = append(keep, m)
		}
	}
	p.Members = keep
	u.Party = ""
	if r := p.Ready; r != nil {
		delete(r.Answers, u.ID)
		p.settleReady() // nobody is left to wait for, perhaps
	}
	// Help calls that were only for this party go with the player.
	keepB := h.d.Beacons[:0]
	for _, b := range h.d.Beacons {
		if b.By == u.ID && b.Scope == "party" {
			continue
		}
		keepB = append(keepB, b)
	}
	h.d.Beacons = keepB
	if len(p.Members) == 0 {
		h.disbandParty(p)
		return
	}
	h.partySay(p, nil, u.Handle+" "+verb+".", "sys")
	if p.Leader == u.ID {
		p.Leader = p.Members[0].ID
		if l := h.d.Users[p.Leader]; l != nil {
			h.partySay(p, nil, l.Handle+" now leads the party.", "sys")
		}
	}
}

// settleReady closes an open ready check once every member has answered.
func (p *hubParty) settleReady() {
	r := p.Ready
	if r == nil || r.Done {
		return
	}
	for _, m := range p.Members {
		if _, ok := r.Answers[m.ID]; !ok {
			return
		}
	}
	r.Done = true
}

func (h *hubService) disbandParty(p *hubParty) {
	for _, m := range p.Members {
		if x := h.d.Users[m.ID]; x != nil && x.Party == p.ID {
			x.Party = ""
		}
	}
	for id := range p.Invited {
		if x := h.d.Users[id]; x != nil {
			delete(x.PartyInv, p.ID)
		}
	}
	delete(h.d.Parties, p.ID)
}

func opPartyCreate(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Name string }](a)
	if e != nil {
		return nil, e
	}
	if h.partyOf(u) != nil {
		return nil, errTaken("You are already in a party. Leave it first.")
	}
	p := h.newParty(u, in.Name)
	return map[string]any{"partyId": p.ID}, nil
}

// invitePlayer puts an invite on the table. strict asks that the two know
// each other (friends, same org) or that the invited player is open to
// invites; the group finder passes false because the player asked to join.
func (h *hubService) invitePlayer(p *hubParty, from, t *hubUser, strict bool) *hubErr {
	if t.ID == from.ID {
		return errBad("That is you.")
	}
	if blockedEither(from, t) {
		return errNo("That player cannot be invited.")
	}
	if p.member(t.ID) != nil {
		return errTaken(t.Handle + " is already in the party.")
	}
	if _, ok := p.Invited[t.ID]; ok {
		return errTaken(t.Handle + " already has an invite.")
	}
	if strict && from.Friends[t.ID] == 0 && !h.shareOrg(from, t) && !t.Open {
		return errNo(t.Handle + " only takes invites from friends and org-mates.")
	}
	if len(p.Invited) >= maxPartyInvites {
		return errLimit("Too many open invites. Wait for some answers first.")
	}
	if len(t.PartyInv) >= maxInvitesEach {
		return errLimit(t.Handle + " has too many open invites right now.")
	}
	if len(p.Members) >= maxPartySize {
		return errLimit("The party is full.")
	}
	inv := hubInvite{From: from.ID, At: h.ms()}
	p.Invited[t.ID] = inv
	t.PartyInv[p.ID] = inv
	return nil
}

func opPartyInvite(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID string }](a)
	if e != nil {
		return nil, e
	}
	t := h.d.Users[in.ID]
	if t == nil {
		return nil, errGone("That player is not on this hub.")
	}
	p := h.partyOf(u)
	made := false
	if p == nil {
		p = h.newParty(u, "")
		made = true
	}
	if e := h.invitePlayer(p, u, t, true); e != nil {
		if made {
			h.disbandParty(p)
		}
		return nil, e
	}
	h.notify(t, "party-invite", u.Handle+" invited you to “"+p.Name+"”.", map[string]string{"type": "party", "id": p.ID})
	return map[string]any{"partyId": p.ID}, nil
}

func (h *hubService) friendOfMember(u *hubUser, p *hubParty) bool {
	for _, m := range p.Members {
		if u.Friends[m.ID] != 0 {
			return true
		}
	}
	return false
}

func opPartyJoin(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ PartyID, Code string }](a)
	if e != nil {
		return nil, e
	}
	var p *hubParty
	if in.PartyID != "" {
		p = h.d.Parties[in.PartyID]
		if p == nil {
			delete(u.PartyInv, in.PartyID)
			return nil, errGone("That party is gone.")
		}
		_, invited := p.Invited[u.ID]
		if !invited && !(p.Open && h.friendOfMember(u, p)) && p.member(u.ID) == nil {
			return nil, errNo("You need an invite to join that party.")
		}
	} else {
		p = h.partyByCode(in.Code)
		if p == nil || !p.Open {
			return nil, errGone("No open party has that code.")
		}
	}
	if p.member(u.ID) != nil {
		return map[string]any{"partyId": p.ID}, nil
	}
	if h.partyOf(u) != nil {
		return nil, errTaken("Leave your current party first.")
	}
	if e := h.joinParty(p, u); e != nil {
		return nil, e
	}
	return map[string]any{"partyId": p.ID}, nil
}

func opPartyDecline(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ PartyID string }](a)
	if e != nil {
		return nil, e
	}
	delete(u.PartyInv, in.PartyID)
	if p := h.d.Parties[in.PartyID]; p != nil {
		delete(p.Invited, u.ID)
	}
	return okResult, nil
}

func opPartyLeave(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	p := h.partyOf(u)
	if p == nil {
		return nil, errGone("You are not in a party.")
	}
	h.leaveParty(p, u, "left")
	return okResult, nil
}

// leading returns the player's party when they lead it.
func (h *hubService) leading(u *hubUser) (*hubParty, *hubErr) {
	p := h.partyOf(u)
	if p == nil {
		return nil, errGone("You are not in a party.")
	}
	if p.Leader != u.ID {
		return nil, errNo("Only the party leader can do that.")
	}
	return p, nil
}

func opPartyKick(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID string }](a)
	if e != nil {
		return nil, e
	}
	p, e := h.leading(u)
	if e != nil {
		return nil, e
	}
	if in.ID == u.ID {
		return nil, errBad("To go yourself, leave the party.")
	}
	if _, ok := p.Invited[in.ID]; ok { // taking back an invite
		delete(p.Invited, in.ID)
		if t := h.d.Users[in.ID]; t != nil {
			delete(t.PartyInv, p.ID)
		}
		return okResult, nil
	}
	t := h.d.Users[in.ID]
	if t == nil || p.member(in.ID) == nil {
		return nil, errGone("That player is not in the party.")
	}
	h.leaveParty(p, t, "was removed")
	h.notify(t, "party", "You were removed from “"+p.Name+"”.", nil)
	return okResult, nil
}

func opPartyLead(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID string }](a)
	if e != nil {
		return nil, e
	}
	p, e := h.leading(u)
	if e != nil {
		return nil, e
	}
	t := h.d.Users[in.ID]
	if t == nil || p.member(in.ID) == nil || t.ID == u.ID {
		return nil, errGone("That player is not in the party.")
	}
	p.Leader = t.ID
	h.partySay(p, nil, t.Handle+" now leads the party.", "sys")
	h.notify(t, "party", "You now lead “"+p.Name+"”.", map[string]string{"type": "party", "id": p.ID})
	return okResult, nil
}

func opPartySet(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		Name, Objective, Rally, Voice *string
		Open                          *bool
	}](a)
	if e != nil {
		return nil, e
	}
	p, e := h.leading(u)
	if e != nil {
		return nil, e
	}
	if in.Name != nil {
		if n := cleanText(*in.Name, 40); n != "" {
			p.Name = n
		}
	}
	if in.Objective != nil {
		p.Objective = cleanText(*in.Objective, 200)
	}
	if in.Rally != nil {
		p.Rally = cleanText(*in.Rally, 60)
	}
	if in.Voice != nil {
		p.Voice = cleanText(*in.Voice, 80)
	}
	if in.Open != nil {
		p.Open = *in.Open
	}
	return okResult, nil
}

func opPartyMe(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Role, Squad, Note *string }](a)
	if e != nil {
		return nil, e
	}
	p := h.partyOf(u)
	if p == nil {
		return nil, errGone("You are not in a party.")
	}
	m := p.member(u.ID)
	if in.Role != nil {
		m.Role = cleanText(*in.Role, 24)
	}
	if in.Squad != nil {
		m.Squad = cleanText(*in.Squad, 24)
	}
	if in.Note != nil {
		m.Note = cleanText(*in.Note, 120)
	}
	return okResult, nil
}

func opPartyMember(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		ID          string
		Role, Squad *string
	}](a)
	if e != nil {
		return nil, e
	}
	p, e := h.leading(u)
	if e != nil {
		return nil, e
	}
	m := p.member(in.ID)
	if m == nil {
		return nil, errGone("That player is not in the party.")
	}
	if in.Role != nil {
		m.Role = cleanText(*in.Role, 24)
	}
	if in.Squad != nil {
		m.Squad = cleanText(*in.Squad, 24)
	}
	return okResult, nil
}

func opPartyReady(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		Start  bool
		Answer *bool
	}](a)
	if e != nil {
		return nil, e
	}
	if in.Start {
		p, e := h.leading(u)
		if e != nil {
			return nil, e
		}
		now := h.ms()
		p.Ready = &readyCheck{By: u.ID, At: now, Until: now + hubReadyWindow.Milliseconds(), Answers: map[string]bool{u.ID: true}}
		p.settleReady()
		h.partySay(p, nil, u.Handle+" started a ready check.", "sys")
		return map[string]any{"until": p.Ready.Until}, nil
	}
	if in.Answer == nil {
		return nil, errBad("Say whether you are ready.")
	}
	p := h.partyOf(u)
	if p == nil {
		return nil, errGone("You are not in a party.")
	}
	r := p.Ready
	if r == nil || r.Done || h.ms() >= r.Until {
		return nil, errGone("There is no ready check right now.")
	}
	r.Answers[u.ID] = *in.Answer
	p.settleReady()
	return okResult, nil
}

func opPartySay(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Text string }](a)
	if e != nil {
		return nil, e
	}
	p := h.partyOf(u)
	if p == nil {
		return nil, errGone("You are not in a party.")
	}
	text := cleanText(in.Text, 300)
	if text == "" {
		return nil, errBad("There is nothing to send.")
	}
	h.partySay(p, u, text, "say")
	p.touched = h.now()
	return map[string]any{"id": p.ChatSeq}, nil
}

// ---- scopes (who a post is for) --------------------------------------------------

// checkScope validates a scope the player picked for a post.
func (h *hubService) checkScope(u *hubUser, scope string, allowed []string) *hubErr {
	if id, ok := strings.CutPrefix(scope, "org:"); ok {
		if !oneOf("org", allowed) {
			return errBad("That audience does not exist for this kind of post.")
		}
		if h.d.Orgs[id] == nil || !u.inOrg(id) {
			return errNo("You are not in that org.")
		}
		return nil
	}
	if !oneOf(scope, allowed) {
		return errBad("Choose who should see this.")
	}
	if scope == "party" && h.partyOf(u) == nil {
		return errNo("You are not in a party.")
	}
	return nil
}

// inScope says whether viewer may see something author posted for scope.
func (h *hubService) inScope(author, viewer *hubUser, scope string) bool {
	if author.ID == viewer.ID {
		return true
	}
	if blockedEither(author, viewer) {
		return false
	}
	if id, ok := strings.CutPrefix(scope, "org:"); ok {
		return author.inOrg(id) && viewer.inOrg(id) && h.d.Orgs[id] != nil
	}
	switch scope {
	case "hub":
		return true
	case "friends":
		return author.Friends[viewer.ID] != 0
	case "party":
		return author.Party != "" && author.Party == viewer.Party
	}
	return false
}

// audience lists the players a scoped post should be announced to. Posts for
// the whole hub are not announced; people find them on the board.
func (h *hubService) audience(author *hubUser, scope string) []*hubUser {
	var ids []string
	if id, ok := strings.CutPrefix(scope, "org:"); ok {
		if o := h.d.Orgs[id]; o != nil {
			ids = sortedKeys(o.Members)
		}
	} else if scope == "friends" {
		ids = sortedKeys(author.Friends)
	} else if scope == "party" {
		if p := h.partyOf(author); p != nil {
			for _, m := range p.Members {
				ids = append(ids, m.ID)
			}
		}
	}
	var out []*hubUser
	for _, id := range ids {
		if x := h.d.Users[id]; x != nil && x.ID != author.ID && !blockedEither(author, x) {
			out = append(out, x)
			if len(out) >= 300 {
				break
			}
		}
	}
	return out
}

// ---- beacons -------------------------------------------------------------------

var beaconKinds = []string{"medical", "rescue", "refuel", "repair", "escort", "combat", "transport", "crew", "other"}

var beaconWords = map[string]string{
	"medical": "medical help", "rescue": "a pickup", "refuel": "fuel", "repair": "repairs", "escort": "an escort",
	"combat": "combat support", "transport": "a lift", "crew": "crew", "other": "help",
}

func opBeaconPost(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		Kind, Place, Note, Scope string
		Minutes                  int
	}](a)
	if e != nil {
		return nil, e
	}
	if !oneOf(in.Kind, beaconKinds) {
		return nil, errBad("Choose what kind of help you need.")
	}
	if e := h.checkScope(u, in.Scope, []string{"friends", "party", "org", "hub"}); e != nil {
		return nil, e
	}
	n := 0
	for _, b := range h.d.Beacons {
		if b.By == u.ID {
			n++
		}
	}
	if n >= maxBeaconsEach {
		return nil, errLimit("You already have three beacons out. Close one first.")
	}
	if in.Minutes == 0 {
		in.Minutes = 30
	}
	now := h.ms()
	b := &hubBeacon{ID: newID("b"), By: u.ID, Kind: in.Kind, Place: cleanText(in.Place, 60), Note: cleanText(in.Note, 200),
		Scope: in.Scope, At: now, Until: now + int64(clampInt(in.Minutes, 5, 180))*60_000, Replies: map[string]beaconReply{}}
	h.d.Beacons = append(h.d.Beacons, b)
	text := u.Handle + " needs " + beaconWords[b.Kind]
	if b.Place != "" {
		text += " at " + b.Place
	}
	for _, x := range h.audience(u, b.Scope) {
		h.notify(x, "beacon", text+".", map[string]string{"type": "beacon", "id": b.ID})
	}
	return map[string]any{"id": b.ID, "until": b.Until}, nil
}

func (h *hubService) beacon(id string) *hubBeacon {
	for _, b := range h.d.Beacons {
		if b.ID == id {
			return b
		}
	}
	return nil
}

func opBeaconRespond(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID, State string }](a)
	if e != nil {
		return nil, e
	}
	b := h.beacon(in.ID)
	var author *hubUser
	if b != nil {
		author = h.d.Users[b.By]
	}
	if b == nil || author == nil || !h.inScope(author, u, b.Scope) {
		return nil, errGone("That beacon is gone.")
	}
	if b.By == u.ID {
		return nil, errBad("That is your own beacon.")
	}
	switch in.State {
	case "none":
		delete(b.Replies, u.ID)
	case "coming", "cant":
		if b.Replies == nil {
			b.Replies = map[string]beaconReply{}
		}
		old, had := b.Replies[u.ID]
		if !had && len(b.Replies) >= maxBeaconReplies {
			return nil, errLimit("Enough people have answered this beacon already.")
		}
		b.Replies[u.ID] = beaconReply{State: in.State, At: h.ms()}
		if in.State == "coming" && old.State != "coming" {
			h.notify(author, "beacon", u.Handle+" is on the way to your beacon.", map[string]string{"type": "beacon", "id": b.ID})
		}
	default:
		return nil, errBad("Answer with coming, cant or none.")
	}
	return okResult, nil
}

func opBeaconClose(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID string }](a)
	if e != nil {
		return nil, e
	}
	b := h.beacon(in.ID)
	if b == nil {
		return nil, errGone("That beacon is gone.")
	}
	if b.By != u.ID && !h.isAdmin(u) {
		return nil, errNo("Only the player who lit the beacon can close it.")
	}
	keep := h.d.Beacons[:0]
	for _, x := range h.d.Beacons {
		if x != b {
			keep = append(keep, x)
		}
	}
	h.d.Beacons = keep
	return okResult, nil
}

// ---- group finder ----------------------------------------------------------------

var lfgActivities = []string{"mining", "salvage", "bounty", "mercenary", "cargo", "trading", "racing", "ground",
	"exploration", "medical", "events", "piracy", "roleplay", "social", "other"}

func opLfgPost(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		Activity, Title, Note, Place, Scope string
		Slots, Minutes                      int
		Voice                               bool
	}](a)
	if e != nil {
		return nil, e
	}
	if !oneOf(in.Activity, lfgActivities) {
		return nil, errBad("Choose what the group will be doing.")
	}
	title := cleanText(in.Title, 60)
	if title == "" {
		return nil, errBad("Give the post a short title.")
	}
	if in.Slots < 1 || in.Slots > 50 {
		return nil, errBad("Say how many players you are looking for (1 to 50).")
	}
	if e := h.checkScope(u, in.Scope, []string{"hub", "friends", "org"}); e != nil {
		return nil, e
	}
	n := 0
	for _, l := range h.d.LFG {
		if l.By == u.ID {
			n++
		}
	}
	if n >= maxLFGEach {
		return nil, errLimit("You already have two posts up. Close one first.")
	}
	if in.Minutes == 0 {
		in.Minutes = 120
	}
	now := h.ms()
	l := &hubLFG{ID: newID("g"), By: u.ID, Activity: in.Activity, Title: title, Note: cleanText(in.Note, 300), Place: cleanText(in.Place, 60),
		Slots: in.Slots, Voice: in.Voice, Scope: in.Scope, At: now, Until: now + int64(clampInt(in.Minutes, 15, 720))*60_000, Asks: map[string]*lfgAsk{}}
	h.d.LFG = append(h.d.LFG, l)
	return map[string]any{"id": l.ID, "until": l.Until}, nil
}

func (h *hubService) lfg(id string) *hubLFG {
	for _, l := range h.d.LFG {
		if l.ID == id {
			return l
		}
	}
	return nil
}

func (l *hubLFG) accepted() int {
	n := 0
	for _, a := range l.Asks {
		if a.Answer == "yes" {
			n++
		}
	}
	return n
}

func opLfgAsk(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID, Note string }](a)
	if e != nil {
		return nil, e
	}
	l := h.lfg(in.ID)
	var author *hubUser
	if l != nil {
		author = h.d.Users[l.By]
	}
	if l == nil || author == nil || !h.inScope(author, u, l.Scope) {
		return nil, errGone("That post is gone.")
	}
	if l.By == u.ID {
		return nil, errBad("That is your own post.")
	}
	if _, ok := l.Asks[u.ID]; ok {
		return nil, errTaken("You already asked to join.")
	}
	if l.accepted() >= l.Slots {
		return nil, errLimit("That group is full.")
	}
	if len(l.Asks) >= maxLFGAsks {
		return nil, errLimit("Too many players have asked already.")
	}
	if l.Asks == nil {
		l.Asks = map[string]*lfgAsk{}
	}
	l.Asks[u.ID] = &lfgAsk{Note: cleanText(in.Note, 200), At: h.ms()}
	h.notify(author, "lfg-ask", u.Handle+" wants to join “"+l.Title+"”.", map[string]string{"type": "lfg", "id": l.ID})
	return okResult, nil
}

func opLfgAnswer(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct {
		ID, UserID string
		Accept     bool
	}](a)
	if e != nil {
		return nil, e
	}
	l := h.lfg(in.ID)
	if l == nil {
		return nil, errGone("That post is gone.")
	}
	if l.By != u.ID {
		return nil, errNo("Only the player who posted this can answer.")
	}
	ask := l.Asks[in.UserID]
	t := h.d.Users[in.UserID]
	if ask == nil || t == nil {
		return nil, errGone("That request is gone.")
	}
	if ask.Answer != "" {
		return nil, errTaken("You already answered that request.")
	}
	ref := map[string]string{"type": "lfg", "id": l.ID}
	if !in.Accept {
		ask.Answer = "no"
		h.notify(t, "lfg-answer", u.Handle+" has no room for you in “"+l.Title+"”.", ref)
		return okResult, nil
	}
	if l.accepted() >= l.Slots {
		return nil, errLimit("Your group is already full.")
	}
	p := h.partyOf(u)
	made := false
	if p == nil {
		p = h.newParty(u, l.Title)
		made = true
	}
	if p.member(t.ID) == nil {
		if _, invited := p.Invited[t.ID]; !invited {
			if e := h.invitePlayer(p, u, t, false); e != nil {
				if made {
					h.disbandParty(p)
				}
				return nil, e
			}
		}
	}
	ask.Answer = "yes"
	h.notify(t, "lfg-answer", u.Handle+" accepted you for “"+l.Title+"”. You are invited to the party.", map[string]string{"type": "party", "id": p.ID})
	return map[string]any{"partyId": p.ID}, nil
}

func opLfgClose(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID string }](a)
	if e != nil {
		return nil, e
	}
	l := h.lfg(in.ID)
	if l == nil {
		return nil, errGone("That post is gone.")
	}
	if l.By != u.ID && !h.isAdmin(u) {
		return nil, errNo("Only the player who posted this can close it.")
	}
	keep := h.d.LFG[:0]
	for _, x := range h.d.LFG {
		if x != l {
			keep = append(keep, x)
		}
	}
	h.d.LFG = keep
	return okResult, nil
}

// ---- notices -----------------------------------------------------------------

func opNoticeRead(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ UpTo int64 }](a)
	if e != nil {
		return nil, e
	}
	if in.UpTo <= 0 || in.UpTo > u.NoticeSeq {
		in.UpTo = u.NoticeSeq
	}
	if in.UpTo > u.NoticeRead {
		u.NoticeRead = in.UpTo
	}
	return okResult, nil
}

func opNoticeClear(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	u.Notices = nil
	u.NoticeRead = u.NoticeSeq
	return okResult, nil
}

// ---- hub administration ----------------------------------------------------------

func opAdminSet(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Name, Motd, Registration *string }](a)
	if e != nil {
		return nil, e
	}
	if !h.isAdmin(u) {
		return nil, errNo("Only the player who runs this hub can do that.")
	}
	if in.Registration != nil {
		if *in.Registration != "open" && *in.Registration != "closed" {
			return nil, errBad("Registration is open or closed.")
		}
		h.d.Registration = *in.Registration
	}
	if in.Name != nil {
		if n := cleanText(*in.Name, 40); n != "" {
			h.d.Name = n
		}
	}
	if in.Motd != nil {
		h.d.Motd = cleanText(*in.Motd, 200)
	}
	return okResult, nil
}

func opAdminCode(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ Regenerate bool }](a)
	if e != nil {
		return nil, e
	}
	if !h.isAdmin(u) {
		return nil, errNo("Only the player who runs this hub can do that.")
	}
	if in.Regenerate || h.d.Code == "" {
		h.d.Code = newCode(8)
	}
	return map[string]any{"code": h.d.Code}, nil
}

func opAdminUsers(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	if !h.isAdmin(u) {
		return nil, errNo("Only the player who runs this hub can do that.")
	}
	list := make([]*hubUser, 0, len(h.d.Users))
	for _, x := range h.d.Users {
		list = append(list, x)
	}
	sort.Slice(list, func(i, j int) bool { return lessFold(list[i].Handle, list[j].Handle) })
	out := make([]map[string]any, 0, len(list))
	for _, x := range list {
		out = append(out, map[string]any{
			"id": x.ID, "handle": x.Handle, "display": x.Display, "created": x.Created,
			"online": h.isOnline(x.ID), "seen": h.lastSeen(x), "orgs": len(x.Orgs), "admin": h.isAdmin(x),
		})
	}
	return map[string]any{"users": out}, nil
}

func opAdminRemove(h *hubService, u *hubUser, a json.RawMessage) (any, *hubErr) {
	in, e := arg[struct{ ID string }](a)
	if e != nil {
		return nil, e
	}
	if !h.isAdmin(u) {
		return nil, errNo("Only the player who runs this hub can do that.")
	}
	t := h.d.Users[in.ID]
	if t == nil {
		return nil, errGone("That player is not on this hub.")
	}
	if t.ID == u.ID {
		return nil, errBad("You cannot remove yourself here. Delete your own account instead.")
	}
	h.removeUser(t)
	return okResult, nil
}
