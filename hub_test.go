package main

// Tests for the social hub. Most of them run on a hub kept in memory, with a
// clock the test moves by hand, so they do not wait for real time. The tests
// near the end go over HTTP on this machine.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode"
	"unicode/utf8"
)

const testCode = "TESTCODE"

// hubT is a hub under test with its own clock.
type hubT struct {
	t   *testing.T
	h   *hubService
	mu  sync.Mutex
	now time.Time
}

func newHubT(t *testing.T) *hubT {
	th := &hubT{t: t, h: newHubService(), now: time.UnixMilli(1_800_000_000_000)}
	th.h.clock = th.clock
	th.h.opLimit, th.h.pollLimit = nil, nil
	th.h.d.Code = testCode
	return th
}

func (th *hubT) clock() time.Time {
	th.mu.Lock()
	defer th.mu.Unlock()
	return th.now
}

func (th *hubT) step(d time.Duration) {
	th.mu.Lock()
	th.now = th.now.Add(d)
	th.mu.Unlock()
}

// pass moves the clock and lets the hub do its housekeeping.
func (th *hubT) pass(d time.Duration) {
	th.step(d)
	th.h.tick()
}

func (th *hubT) ms() int64 { return th.clock().UnixMilli() }

// user makes an account the way another helper would: with the join code.
func (th *hubT) user(handle string) string {
	th.t.Helper()
	id, _, e := th.h.Register(handle, testCode, false)
	if e != nil {
		th.t.Fatalf("register %q: %s", handle, e.Msg)
	}
	return id
}

func jsonMap(t *testing.T, v any) map[string]any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("not a JSON object: %s", b)
	}
	return m
}

// do runs one operation. Every operation happens a little later than the
// one before, so "newest first" lists have one right order.
func (th *hubT) do(uid, op string, args any) (map[string]any, *hubErr) {
	th.t.Helper()
	th.step(10 * time.Millisecond)
	var raw json.RawMessage
	if args != nil {
		b, err := json.Marshal(args)
		if err != nil {
			th.t.Fatalf("marshal arguments of %s: %v", op, err)
		}
		raw = b
	}
	r, e := th.h.Do(uid, op, raw)
	if e != nil {
		return nil, e
	}
	return jsonMap(th.t, r), nil
}

func (th *hubT) ok(uid, op string, args any) map[string]any {
	th.t.Helper()
	r, e := th.do(uid, op, args)
	if e != nil {
		th.t.Fatalf("%s %v: refused (%s) %s", op, args, e.Code, e.Msg)
	}
	return r
}

// no expects a refusal with the given code and returns its sentence.
func (th *hubT) no(uid, op string, args any, code string) string {
	th.t.Helper()
	_, e := th.do(uid, op, args)
	if e == nil {
		th.t.Fatalf("%s %v: went through, want it refused with %q", op, args, code)
	}
	if e.Code != code {
		th.t.Fatalf("%s %v: refused with %q (%s), want %q", op, args, e.Code, e.Msg, code)
	}
	plainSentence(th.t, e.Msg)
	return e.Msg
}

// plainSentence checks that a refusal is something a player can read.
func plainSentence(t *testing.T, msg string) {
	t.Helper()
	first, _ := utf8.DecodeRuneInString(msg)
	if msg == "" || msg != strings.TrimSpace(msg) || !strings.HasSuffix(msg, ".") ||
		!(unicode.IsUpper(first) || first == '“') ||
		strings.Contains(msg, "%!") || strings.Contains(msg, "<nil>") || strings.ContainsAny(msg, "{}\n\t") {
		t.Errorf("not a plain sentence for a player: %q", msg)
	}
}

// view is what the player's tablet would be shown, as decoded JSON.
func (th *hubT) view(uid string) map[string]any {
	th.t.Helper()
	th.h.mu.Lock()
	u := th.h.d.Users[uid]
	if u == nil {
		th.h.mu.Unlock()
		th.t.Fatalf("no account %s", uid)
	}
	b, err := json.Marshal(th.h.partsFor(u))
	th.h.mu.Unlock()
	if err != nil {
		th.t.Fatalf("view of %s: %v", uid, err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		th.t.Fatalf("view of %s: %v", uid, err)
	}
	return m
}

func (th *hubT) orgView(uid, orgID string) map[string]any {
	th.t.Helper()
	o, _ := th.view(uid)["org:"+orgID].(map[string]any)
	if o == nil {
		th.t.Fatalf("%s does not see org %s", uid, orgID)
	}
	return o
}

func (th *hubT) befriend(a, b string) {
	th.t.Helper()
	th.ok(a, "friend.add", obj{"id": b})
	th.ok(b, "friend.answer", obj{"id": a, "accept": true})
}

// at walks decoded JSON: at(v, "party", "members", 0, "handle").
func at(v any, path ...any) any {
	for _, p := range path {
		switch k := p.(type) {
		case string:
			m, _ := v.(map[string]any)
			v = m[k]
		case int:
			l, _ := v.([]any)
			if k < 0 || k >= len(l) {
				return nil
			}
			v = l[k]
		}
	}
	return v
}

func list(v any, path ...any) []any { l, _ := at(v, path...).([]any); return l }
func str(v any, path ...any) string { s, _ := at(v, path...).(string); return s }
func num(v any, path ...any) float64 {
	f, _ := at(v, path...).(float64)
	return f
}
func yes(v any, path ...any) bool { b, _ := at(v, path...).(bool); return b }

// field collects one field of every entry of a list.
func field(l []any, name string) []string {
	out := []string{}
	for _, x := range l {
		out = append(out, str(x, name))
	}
	return out
}

// byID finds the entry of a list with that id.
func byID(l []any, id string) map[string]any {
	for _, x := range l {
		if str(x, "id") == id {
			return x.(map[string]any)
		}
	}
	return nil
}

func noticeTexts(view map[string]any) []string { return field(list(view, "notices", "items"), "text") }

func has(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

func eq(t *testing.T, what string, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s: got %#v, want %#v", what, got, want)
	}
}

// ---- accounts ------------------------------------------------------------------

func TestHubHandlesAndRegistration(t *testing.T) {
	th := newHubT(t)
	for _, bad := range []string{"", "ab", "has space", "twenty-five-characters-xx", "ünïcode", "semi;colon", "a.b", "<b>bold</b>"} {
		if _, _, e := th.h.Register(bad, testCode, false); e == nil || e.Code != "bad-request" {
			t.Errorf("handle %q: got %v, want bad-request", bad, e)
		}
	}
	for _, good := range []string{"abc", "Ada_Host", "Kestrel-9", "twenty-four-characters-x", "007"} {
		if _, _, e := th.h.Register(good, testCode, false); e != nil {
			t.Errorf("handle %q refused: %s", good, e.Msg)
		}
	}
	if _, _, e := th.h.Register("ada_host", testCode, false); e == nil || e.Code != "conflict" {
		t.Errorf("same handle in other case: got %v, want conflict", e)
	}
	// Spaces around the handle and the code, and a code in lower case, are fine.
	if id, secret, e := th.h.Register("  Ben  ", " testcode ", false); e != nil || id == "" || len(secret) < 40 {
		t.Errorf("tidy input refused: %v", e)
	}

	// The join code.
	for _, code := range []string{"", "WRONGONE", "TESTCOD", "TESTCODEX"} {
		if _, _, e := th.h.Register("Cid", code, false); e == nil || e.Code != "bad-code" {
			t.Errorf("code %q: got %v, want bad-code", code, e)
		}
	}
	// A hub that was never shared has no code: nobody gets in from outside.
	fresh := newHubService()
	if _, _, e := fresh.Register("Cid", "", false); e == nil || e.Code != "bad-code" {
		t.Errorf("hub without a code: got %v, want bad-code", e)
	}
	// The helper that owns the hub needs no code, and runs the hub.
	owner, _, e := th.h.Register("Owner", "", true)
	if e != nil || th.h.d.Admin != owner {
		t.Fatalf("local account: %v, admin %q", e, th.h.d.Admin)
	}
	if !yes(th.view(owner), "hub", "admin") || yes(th.view(th.h.byHandle["ben"]), "hub", "admin") {
		t.Error("admin flag in the view is wrong")
	}

	// Closed for new players: the code no longer helps, the owner still gets in.
	th.ok(owner, "admin.set", obj{"registration": "closed"})
	if _, _, e := th.h.Register("Cid", testCode, false); e == nil || e.Code != "not-allowed" {
		t.Errorf("closed hub: got %v, want not-allowed", e)
	}
	th.ok(owner, "admin.set", obj{"registration": "open"})

	// Renaming.
	ada := th.h.byHandle["ada_host"]
	th.no(ada, "me.rename", obj{"handle": "ben"}, "conflict")
	th.no(ada, "me.rename", obj{"handle": "x"}, "bad-request")
	eq(t, "rename to own handle in other case", th.ok(ada, "me.rename", obj{"handle": "ADA_host"})["handle"], "ADA_host")
	th.ok(ada, "me.rename", obj{"handle": "Ada2"})
	eq(t, "handle in view", str(th.view(ada), "me", "handle"), "Ada2")
	if _, _, e := th.h.Register("Ada_Host", testCode, false); e != nil {
		t.Errorf("the old handle should be free again: %s", e.Msg)
	}
	th.ok(owner, "friend.add", obj{"handle": "ada2"})

	// A hub that is out of space takes no new accounts.
	th.h.mu.Lock()
	th.h.full = true
	th.h.mu.Unlock()
	if _, _, e := th.h.Register("Dee", testCode, false); e == nil || e.Code != "limit" {
		t.Errorf("full hub: got %v, want limit", e)
	}
}

func TestHubAdminHandleOnHubOnlyServer(t *testing.T) {
	th := newHubT(t)
	th.h.adminHandle = "Boss"
	ben := th.user("Ben")
	// The handle that names the admin is not for the taking by a rename.
	th.no(ben, "me.rename", obj{"handle": "boss"}, "conflict")
	th.no(ben, "admin.users", nil, "not-allowed")
	boss := th.user("BOSS")
	eq(t, "admin", th.h.d.Admin, boss)
	th.ok(boss, "admin.users", nil)
	// Once there is an admin the handle stays out of reach, also after the
	// admin took another name: it would make its holder the admin if the
	// admin's account ever went away.
	th.ok(boss, "me.rename", obj{"handle": "Chief"})
	if _, _, e := th.h.Register("Boss", testCode, false); e == nil || e.Code != "conflict" {
		t.Errorf("the admin handle was given out: %v", e)
	}
	th.no(ben, "me.rename", obj{"handle": "BOSS"}, "conflict")
	eq(t, "admin after rename", th.h.d.Admin, boss)
	th.ok(boss, "me.rename", obj{"handle": "Boss"})
}

func TestHubAdmin(t *testing.T) {
	th := newHubT(t)
	admin, _, _ := th.h.Register("Owner", "", true)
	ben, cid := th.user("Ben"), th.user("Cid")
	for op, args := range map[string]obj{
		"admin.set": {"name": "Mine now"}, "admin.code": {"regenerate": true}, "admin.users": nil, "admin.remove": {"id": admin},
	} {
		th.no(ben, op, args, "not-allowed")
	}
	eq(t, "hub name untouched", th.h.d.Name, hubDefaultName)
	eq(t, "code untouched", th.h.d.Code, testCode)

	th.no(admin, "admin.set", obj{"registration": "maybe"}, "bad-request")
	th.ok(admin, "admin.set", obj{"name": "  Friday   crew ", "motd": strings.Repeat("m", 300)})
	eq(t, "name", str(th.view(ben), "hub", "name"), "Friday crew")
	eq(t, "motd is cut at 200", len(str(th.view(ben), "hub", "motd")), 200)
	th.ok(admin, "admin.set", obj{"name": "   "}) // an empty name changes nothing
	eq(t, "name kept", th.h.d.Name, "Friday crew")

	eq(t, "code shown", th.ok(admin, "admin.code", nil)["code"], testCode)
	fresh := str(th.ok(admin, "admin.code", obj{"regenerate": true}), "code")
	if fresh == testCode || !regexp.MustCompile(`^[A-HJ-NP-Z2-9]{8}$`).MatchString(fresh) {
		t.Errorf("new code %q", fresh)
	}
	if _, _, e := th.h.Register("Dee", testCode, false); e == nil || e.Code != "bad-code" {
		t.Errorf("old code after a new one was made: %v", e)
	}

	users := list(th.ok(admin, "admin.users", nil), "users")
	eq(t, "admin.users", field(users, "handle"), []string{"Ben", "Cid", "Owner"})
	th.no(admin, "admin.remove", obj{"id": admin}, "bad-request")
	th.no(admin, "admin.remove", obj{"id": "unope"}, "not-found")

	// Removing a player takes everything that hung on them.
	th.befriend(ben, cid)
	th.ok(ben, "party.invite", obj{"id": cid})
	th.ok(ben, "beacon.post", obj{"kind": "medical", "scope": "hub"})
	org := str(th.ok(ben, "org.create", obj{"name": "Bens", "tag": "BEN"}), "orgId")
	th.ok(admin, "admin.remove", obj{"id": ben})
	v := th.view(cid)
	if len(list(v, "friends")) != 0 || len(list(v, "partyInvites")) != 0 || len(list(v, "beacons")) != 0 {
		t.Errorf("leftovers of a removed player: %v", v)
	}
	if th.h.d.Orgs[org] != nil || len(th.h.d.Parties) != 0 {
		t.Error("the removed player's org or party is still there")
	}
	if _, e := th.do(ben, "me.set", obj{"activity": "x"}); e == nil || e.Code != "auth" {
		t.Errorf("removed account: got %v, want auth", e)
	}
	checkHub(t, th.h)
}

func TestHubProfileAndDelete(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	th.befriend(ada, ben)
	th.no(ada, "me.set", obj{"status": "invisible"}, "bad-request")
	th.ok(ada, "me.set", obj{"display": "Ada L.", "status": "busy", "activity": "Mining", "place": "Aaron Halo", "ship": "MOLE", "bio": "Line one\n\n\n\nLine two", "open": true})
	me := th.view(ada)["me"]
	eq(t, "display", str(me, "display"), "Ada L.")
	eq(t, "bio keeps one empty line", str(me, "bio"), "Line one\n\nLine two")
	eq(t, "open", yes(me, "open"), true)
	// Only the fields that were sent change.
	th.ok(ada, "me.set", obj{"activity": "Hauling"})
	me = th.view(ada)["me"]
	eq(t, "status kept", str(me, "status"), "busy")
	eq(t, "place kept", str(me, "place"), "Aaron Halo")
	eq(t, "activity", str(me, "activity"), "Hauling")

	// Ships: tidied, no doubles (whatever the case), 60 at most.
	eq(t, "ship count", th.ok(ada, "me.ships", obj{"ships": []string{"MOLE", " mole ", "", "Prospector"}})["count"], float64(2))
	eq(t, "ships", at(th.view(ada), "me", "ships"), []any{"MOLE", "Prospector"})
	many := []string{}
	for i := 0; i < maxShips+1; i++ {
		many = append(many, fmt.Sprintf("Ship %d", i))
	}
	th.no(ada, "me.ships", obj{"ships": many}, "limit")
	th.ok(ada, "me.ships", obj{"ships": many[:maxShips]})

	th.no(ada, "me.delete", nil, "bad-request")
	th.no(ada, "me.delete", obj{"confirm": false}, "bad-request")
	th.ok(ada, "me.delete", obj{"confirm": true})
	if len(list(th.view(ben), "friends")) != 0 {
		t.Error("a deleted account is still on a friends list")
	}
	if _, e := th.do(ada, "me.set", nil); e == nil || e.Code != "auth" {
		t.Errorf("deleted account: got %v, want auth", e)
	}
	if _, _, e := th.h.Register("Ada", testCode, false); e != nil {
		t.Errorf("the handle of a deleted account should be free: %s", e.Msg)
	}
}

// ---- friends and blocking --------------------------------------------------------

func TestHubFriends(t *testing.T) {
	th := newHubT(t)
	ada, ben, cid := th.user("Ada"), th.user("Ben"), th.user("Cid")

	th.no(ada, "friend.add", obj{"handle": "ada"}, "bad-request")
	th.no(ada, "friend.add", obj{"handle": "Nobody"}, "not-found")
	th.no(ada, "friend.add", obj{"id": "unope"}, "not-found")
	eq(t, "request", th.ok(ada, "friend.add", obj{"handle": "ben"})["requested"], true)
	th.no(ada, "friend.add", obj{"id": ben}, "conflict")
	eq(t, "Ada's open requests", field(list(th.view(ada), "requests", "out"), "handle"), []string{"Ben"})
	eq(t, "Ben's requests", field(list(th.view(ben), "requests", "in"), "handle"), []string{"Ada"})
	eq(t, "Ben is told", noticeTexts(th.view(ben)), []string{"Ada wants to be your friend."})

	// Only the player who was asked can answer.
	th.no(ada, "friend.answer", obj{"id": ben, "accept": true}, "not-found")
	th.no(cid, "friend.answer", obj{"id": ada, "accept": true}, "not-found")
	th.ok(ben, "friend.answer", obj{"id": ada, "accept": false})
	if len(list(th.view(ada), "requests", "out"))+len(list(th.view(ben), "requests", "in"))+len(list(th.view(ada), "friends")) != 0 {
		t.Error("a declined request left something behind")
	}

	// Asking back counts as a yes.
	th.ok(ada, "friend.add", obj{"id": ben})
	eq(t, "asking back", th.ok(ben, "friend.add", obj{"handle": "ADA"})["friends"], true)
	eq(t, "Ada's friends", field(list(th.view(ada), "friends"), "handle"), []string{"Ben"})
	eq(t, "Ben's friends", field(list(th.view(ben), "friends"), "handle"), []string{"Ada"})
	if !has(noticeTexts(th.view(ada)), "Ben accepted your friend request.") {
		t.Errorf("Ada was not told: %v", noticeTexts(th.view(ada)))
	}
	th.no(ada, "friend.add", obj{"id": ben}, "conflict")

	// friend.remove takes back a request…
	th.ok(ada, "friend.add", obj{"id": cid})
	th.ok(ada, "friend.remove", obj{"id": cid})
	if len(list(th.view(cid), "requests", "in")) != 0 {
		t.Error("a request that was taken back is still shown")
	}
	th.no(ada, "friend.remove", obj{"id": cid}, "not-found")
	// …and ends a friendship, for both.
	th.ok(ben, "friend.remove", obj{"id": ada})
	if len(list(th.view(ada), "friends"))+len(list(th.view(ben), "friends")) != 0 {
		t.Error("the friendship is not over on both sides")
	}

	// Finding people: by the start of the handle or of the display name.
	th.ok(ben, "me.set", obj{"display": "Zed"})
	th.no(ada, "user.find", obj{"q": "b"}, "bad-request")
	eq(t, "find by handle", field(list(th.ok(ada, "user.find", obj{"q": "BE"}), "users"), "handle"), []string{"Ben"})
	eq(t, "find by display", field(list(th.ok(ada, "user.find", obj{"q": "ze"}), "users"), "handle"), []string{"Ben"})
	eq(t, "never yourself", len(list(th.ok(ada, "user.find", obj{"q": "ad"}), "users")), 0)
	checkHub(t, th.h)
}

func TestHubFriendLimits(t *testing.T) {
	th := newHubT(t)
	ada := th.user("Ada")
	var others []string
	for i := 0; i < maxOpenRequests+1; i++ {
		others = append(others, th.user(fmt.Sprintf("P%03d", i)))
	}
	for _, id := range others[:maxOpenRequests] {
		th.ok(ada, "friend.add", obj{"id": id})
	}
	th.no(ada, "friend.add", obj{"id": others[maxOpenRequests]}, "limit")
}

func TestHubBlocking(t *testing.T) {
	th := newHubT(t)
	ada, ben, cid := th.user("Ada"), th.user("Ben"), th.user("Cid")
	th.befriend(ada, ben)
	th.ok(ada, "party.invite", obj{"id": ben})
	th.ok(cid, "friend.add", obj{"id": ben})
	beacon := str(th.ok(ada, "beacon.post", obj{"kind": "medical", "scope": "hub"}), "id")
	eq(t, "before the block Ben sees the beacon", len(list(th.view(ben), "beacons")), 1)

	th.no(ben, "block.set", obj{"id": ben, "on": true}, "not-found")
	th.no(ben, "block.set", obj{"id": "unope", "on": true}, "not-found")
	th.ok(ben, "block.set", obj{"id": ada, "on": true})

	va, vb := th.view(ada), th.view(ben)
	if len(list(va, "friends"))+len(list(vb, "friends")) != 0 {
		t.Error("blocking did not end the friendship")
	}
	if len(list(vb, "partyInvites")) != 0 || len(list(va, "party", "invited")) != 0 {
		t.Error("blocking did not take the party invite away")
	}
	eq(t, "block list", field(list(vb, "blocked"), "handle"), []string{"Ada"})
	eq(t, "the other request is untouched", field(list(vb, "requests", "in"), "handle"), []string{"Cid"})
	if len(list(va, "blocked")) != 0 {
		t.Error("the blocked player can see that they are blocked")
	}

	// To the blocked player, the other one seems not to exist.
	th.no(ada, "friend.add", obj{"handle": "Ben"}, "not-found")
	eq(t, "cannot be found", len(list(th.ok(ada, "user.find", obj{"q": "be"}), "users")), 0)
	th.no(ada, "party.invite", obj{"id": ben}, "not-allowed")
	// The one who blocked is told why they cannot add.
	th.no(ben, "friend.add", obj{"id": ada}, "not-allowed")
	// Posts are hidden both ways.
	eq(t, "Ben no longer sees Ada's beacon", len(list(th.view(ben), "beacons")), 0)
	th.no(ben, "beacon.respond", obj{"id": beacon, "state": "coming"}, "not-found")
	th.ok(ben, "lfg.post", obj{"activity": "mining", "title": "Rocks", "slots": 2, "scope": "hub"})
	eq(t, "Ada does not see Ben's post", len(list(th.view(ada), "lfg")), 0)
	eq(t, "Cid does", len(list(th.view(cid), "lfg")), 1)

	th.ok(ben, "block.set", obj{"id": ada, "on": false})
	th.ok(ben, "block.set", obj{"id": ada, "on": false}) // again changes nothing
	eq(t, "visible again", len(list(th.view(ben), "beacons")), 1)
	th.ok(ada, "friend.add", obj{"handle": "Ben"})
	checkHub(t, th.h)
}

// ---- party ---------------------------------------------------------------------

func TestHubParty(t *testing.T) {
	th := newHubT(t)
	ada, ben, cid, dee := th.user("Ada"), th.user("Ben"), th.user("Cid"), th.user("Dee")

	th.no(ada, "party.leave", nil, "not-found")
	th.no(ada, "party.invite", obj{"id": "unope"}, "not-found")
	th.no(ada, "party.invite", obj{"id": ada}, "bad-request")
	// A stranger cannot be invited, and the try leaves no empty party behind.
	th.no(ada, "party.invite", obj{"id": ben}, "not-allowed")
	if th.view(ada)["party"] != nil || len(th.h.d.Parties) != 0 {
		t.Error("a refused invite left a party behind")
	}
	// …unless they are open to invites.
	th.ok(dee, "me.set", obj{"open": true})
	th.ok(ada, "party.invite", obj{"id": dee})
	th.ok(dee, "party.decline", obj{"partyId": str(th.view(ada), "party", "id")})
	th.ok(ada, "party.leave", nil)

	th.befriend(ada, ben)
	pid := str(th.ok(ada, "party.invite", obj{"id": ben}), "partyId")
	va, vb := th.view(ada), th.view(ben)
	eq(t, "party name", str(va, "party", "name"), "Ada's party")
	eq(t, "Ada leads", yes(va, "party", "iLead"), true)
	eq(t, "open invites", field(list(va, "party", "invited"), "handle"), []string{"Ben"})
	eq(t, "Ben's invite", str(vb, "partyInvites", 0, "partyId"), pid)
	eq(t, "Ben's invite is from", str(vb, "partyInvites", 0, "from", "handle"), "Ada")
	eq(t, "Ben is told", noticeTexts(vb)[0], "Ada invited you to “Ada's party”.")
	th.no(ada, "party.invite", obj{"id": ben}, "conflict")

	th.no(cid, "party.join", obj{"partyId": pid}, "not-allowed")
	th.no(cid, "party.join", obj{"partyId": "pnope"}, "not-found")
	th.no(cid, "party.join", obj{"code": str(va, "party", "code")}, "not-found") // not an open party
	th.ok(ben, "party.join", obj{"partyId": pid})
	th.ok(ben, "party.join", obj{"partyId": pid}) // already in: fine
	th.no(ben, "party.create", obj{"name": "Other"}, "conflict")
	th.no(ada, "party.invite", obj{"id": ben}, "conflict")

	// What only the leader may do.
	for op, args := range map[string]obj{
		"party.set": {"name": "Mine"}, "party.kick": {"id": ada}, "party.lead": {"id": ben},
		"party.member": {"id": ada, "role": "Cook"}, "party.ready": {"start": true},
	} {
		th.no(ben, op, args, "not-allowed")
	}
	eq(t, "name untouched", str(th.view(ada), "party", "name"), "Ada's party")

	th.ok(ada, "party.set", obj{"name": "  Dig   night ", "objective": "Quantanium", "rally": "ARC-L1", "voice": "Channel 3", "open": true})
	va = th.view(ada)
	eq(t, "name", str(va, "party", "name"), "Dig night")
	eq(t, "objective", str(va, "party", "objective"), "Quantanium")
	code := str(va, "party", "code")
	if !regexp.MustCompile(`^[A-HJ-NP-Z2-9]{6}$`).MatchString(code) {
		t.Errorf("party code %q", code)
	}
	// An open party: anyone with the code, and friends of members without it.
	th.no(cid, "party.join", obj{"partyId": pid}, "not-allowed")
	th.no(cid, "party.join", obj{"code": "ZZZZZZ"}, "not-found")
	th.ok(cid, "party.join", obj{"code": strings.ToLower(code)})
	th.befriend(dee, cid)
	th.ok(dee, "party.join", obj{"partyId": pid})
	eq(t, "members in joining order", field(list(th.view(ada), "party", "members"), "handle"), []string{"Ada", "Ben", "Cid", "Dee"})

	th.ok(ben, "party.me", obj{"role": "Gunner", "squad": "Alpha", "note": "Back at nine"})
	th.ok(ada, "party.member", obj{"id": cid, "role": "Pilot"})
	th.no(ada, "party.member", obj{"id": "unope", "role": "Pilot"}, "not-found")
	members := list(th.view(dee), "party", "members")
	eq(t, "Ben's role", str(byID(members, ben), "role"), "Gunner")
	eq(t, "Ben's note", str(byID(members, ben), "note"), "Back at nine")
	eq(t, "Cid's role", str(byID(members, cid), "role"), "Pilot")
	eq(t, "me flag", yes(byID(members, dee), "me"), true)

	th.no(ben, "party.say", obj{"text": " \n "}, "bad-request")
	th.ok(ben, "party.say", obj{"text": "Lasers  warm"})
	chat := list(th.view(cid), "party", "chat")
	last := chat[len(chat)-1]
	eq(t, "chat line", []string{str(last, "handle"), str(last, "text"), str(last, "kind")}, []string{"Ben", "Lasers warm", "say"})
	th.no(th.user("Eve"), "party.say", obj{"text": "Hello?"}, "not-found")

	th.no(ada, "party.kick", obj{"id": ada}, "bad-request")
	th.ok(ada, "party.kick", obj{"id": dee})
	th.no(ada, "party.kick", obj{"id": dee}, "not-found")
	if th.view(dee)["party"] != nil || !has(noticeTexts(th.view(dee)), "You were removed from “Dig night”.") {
		t.Error("the removed member still has the party, or was not told")
	}

	th.no(ada, "party.lead", obj{"id": dee}, "not-found")
	th.ok(ada, "party.lead", obj{"id": cid})
	eq(t, "Cid leads", yes(th.view(cid), "party", "iLead"), true)
	th.no(ada, "party.set", obj{"name": "Back to me"}, "not-allowed")
	th.ok(cid, "party.lead", obj{"id": ada})

	// When the leader leaves, the member who has been there longest leads.
	th.ok(ada, "party.leave", nil)
	vb = th.view(ben)
	eq(t, "Ben leads after Ada left", yes(vb, "party", "iLead"), true)
	texts := field(list(vb, "party", "chat"), "text")
	if !has(texts, "Ada left.") || !has(texts, "Ben now leads the party.") {
		t.Errorf("the party was not told: %v", texts)
	}
	th.ok(ben, "party.leave", nil)
	eq(t, "then Cid", yes(th.view(cid), "party", "iLead"), true)

	// The last member leaving ends the party and its open invites.
	th.ok(cid, "party.invite", obj{"id": dee})
	th.ok(cid, "party.leave", nil)
	if len(th.h.d.Parties) != 0 || len(list(th.view(dee), "partyInvites")) != 0 {
		t.Error("an empty party, or an invite to it, is still there")
	}
	th.no(dee, "party.join", obj{"partyId": pid}, "not-found")
	checkHub(t, th.h)
}

func TestHubPartyLimitsAndIdle(t *testing.T) {
	th := newHubT(t)
	ada := th.user("Ada")
	th.ok(ada, "party.create", obj{"name": strings.Repeat("n", 100)})
	eq(t, "name is cut at 40", len(str(th.view(ada), "party", "name")), 40)
	for i := 0; i < maxPartyChat+20; i++ {
		th.ok(ada, "party.say", obj{"text": fmt.Sprintf("line %d", i)})
	}
	chat := list(th.view(ada), "party", "chat")
	eq(t, "chat lines kept", len(chat), maxPartyChat)
	eq(t, "the newest line is last", str(chat[len(chat)-1], "text"), fmt.Sprintf("line %d", maxPartyChat+19))

	// Open invites per party.
	for i := 0; i < maxPartyInvites+1; i++ {
		p := th.user(fmt.Sprintf("P%03d", i))
		th.ok(p, "me.set", obj{"open": true})
		if i < maxPartyInvites {
			th.ok(ada, "party.invite", obj{"id": p})
		} else {
			th.no(ada, "party.invite", obj{"id": p}, "limit")
		}
	}

	// A party nobody has been around for is removed after 12 hours.
	th.pass(hubPartyIdle - time.Minute)
	if th.view(ada)["party"] == nil {
		t.Fatal("the party went too early")
	}
	th.pass(2 * time.Minute)
	if th.view(ada)["party"] != nil || len(th.h.d.Parties) != 0 {
		t.Error("an idle party was not removed")
	}
	checkHub(t, th.h)
}

func TestHubReadyCheck(t *testing.T) {
	th := newHubT(t)
	ada, ben, cid := th.user("Ada"), th.user("Ben"), th.user("Cid")
	th.befriend(ada, ben)
	th.befriend(ada, cid)
	pid := str(th.ok(ada, "party.invite", obj{"id": ben}), "partyId")
	th.ok(ada, "party.invite", obj{"id": cid})
	th.ok(ben, "party.join", obj{"partyId": pid})
	th.ok(cid, "party.join", obj{"partyId": pid})
	ready := func() any { return th.view(ada)["party"].(map[string]any)["ready"] }

	th.no(ben, "party.ready", obj{"answer": true}, "not-found") // none running
	until := num(th.ok(ada, "party.ready", obj{"start": true}), "until")
	eq(t, "a ready check runs for 60 seconds", int64(until)-th.ms(), hubReadyWindow.Milliseconds())
	th.no(ben, "party.ready", nil, "bad-request")
	th.ok(ben, "party.ready", obj{"answer": false})
	th.ok(ben, "party.ready", obj{"answer": true}) // may change while it is open
	eq(t, "open while Cid has not answered", yes(ready(), "open"), true)
	eq(t, "answers", at(ready(), "answers"), map[string]any{ada: true, ben: true})
	eq(t, "Cid's answer in the member list", at(byID(list(th.view(ada), "party", "members"), cid), "ready"), nil)
	th.ok(cid, "party.ready", obj{"answer": false})
	eq(t, "closed once everyone answered", yes(ready(), "open"), false)
	th.no(cid, "party.ready", obj{"answer": true}, "not-found")

	// Time runs out.
	th.ok(ada, "party.ready", obj{"start": true})
	th.pass(hubReadyWindow + time.Second)
	eq(t, "closed after 60 seconds", yes(ready(), "open"), false)
	th.no(ben, "party.ready", obj{"answer": true}, "not-found")
	// It stays on show for ten minutes.
	th.pass(hubReadyKeep - 30*time.Second)
	if ready() == nil {
		t.Fatal("the finished ready check went too early")
	}
	th.pass(time.Minute)
	eq(t, "gone after ten minutes", ready(), nil)

	// The one member everyone waits for leaves: nobody is left to wait for.
	th.ok(ada, "party.ready", obj{"start": true})
	th.ok(ben, "party.ready", obj{"answer": true})
	th.ok(cid, "party.leave", nil)
	eq(t, "closed when the missing member left", yes(ready(), "open"), false)
}

// ---- beacons -------------------------------------------------------------------

func TestHubBeacons(t *testing.T) {
	th := newHubT(t)
	admin, _, _ := th.h.Register("Owner", "", true)
	ada, ben, cid := th.user("Ada"), th.user("Ben"), th.user("Cid")
	th.befriend(ada, ben)

	th.no(ada, "beacon.post", obj{"kind": "pizza", "scope": "hub"}, "bad-request")
	th.no(ada, "beacon.post", obj{"kind": "medical", "scope": "everyone"}, "bad-request")
	th.no(ada, "beacon.post", obj{"kind": "medical"}, "bad-request")
	th.no(ada, "beacon.post", obj{"kind": "medical", "scope": "party"}, "not-allowed")
	th.no(ada, "beacon.post", obj{"kind": "medical", "scope": "org:onope"}, "not-allowed")

	r := th.ok(ada, "beacon.post", obj{"kind": "medical", "place": "Daymar", "note": "In the bunker", "scope": "friends"})
	id := str(r, "id")
	eq(t, "30 minutes unless told otherwise", int64(num(r, "until"))-th.ms(), int64(30*60_000))
	b := at(th.view(ben), "beacons", 0)
	eq(t, "what a friend sees", []any{str(b, "kind"), str(b, "place"), str(b, "note"), str(b, "by", "handle"), yes(b, "mine"), str(b, "myState")},
		[]any{"medical", "Daymar", "In the bunker", "Ada", false, ""})
	eq(t, "the author sees it as theirs", yes(th.view(ada), "beacons", 0, "mine"), true)
	eq(t, "a stranger does not see it", len(list(th.view(cid), "beacons")), 0)
	eq(t, "friends are told", noticeTexts(th.view(ben))[0], "Ada needs medical help at Daymar.")
	eq(t, "strangers are not", len(noticeTexts(th.view(cid))), 0)

	th.no(cid, "beacon.respond", obj{"id": id, "state": "coming"}, "not-found")
	th.no(ada, "beacon.respond", obj{"id": id, "state": "coming"}, "bad-request")
	th.no(ben, "beacon.respond", obj{"id": id, "state": "perhaps"}, "bad-request")
	th.ok(ben, "beacon.respond", obj{"id": id, "state": "coming"})
	eq(t, "the answer is shown", []string{str(th.view(ada), "beacons", 0, "replies", 0, "handle"), str(th.view(ada), "beacons", 0, "replies", 0, "state")}, []string{"Ben", "coming"})
	eq(t, "my own answer", str(th.view(ben), "beacons", 0, "myState"), "coming")
	eq(t, "the author is told", noticeTexts(th.view(ada))[0], "Ben is on the way to your beacon.")
	th.ok(ben, "beacon.respond", obj{"id": id, "state": "cant"})
	eq(t, "changed answer", str(th.view(ada), "beacons", 0, "replies", 0, "state"), "cant")
	th.ok(ben, "beacon.respond", obj{"id": id, "state": "none"})
	eq(t, "answer taken back", len(list(th.view(ada), "beacons", 0, "replies")), 0)

	// How long a beacon may burn: 5 to 180 minutes. Three at a time.
	short := th.ok(ada, "beacon.post", obj{"kind": "refuel", "scope": "hub", "minutes": 1})
	eq(t, "at least 5 minutes", int64(num(short, "until"))-th.ms(), int64(5*60_000))
	long := th.ok(ada, "beacon.post", obj{"kind": "repair", "scope": "hub", "minutes": 100000})
	eq(t, "at most 180 minutes", int64(num(long, "until"))-th.ms(), int64(180*60_000))
	th.no(ada, "beacon.post", obj{"kind": "crew", "scope": "hub"}, "limit")
	eq(t, "the whole hub sees hub beacons, newest first", field(list(th.view(cid), "beacons"), "kind"), []string{"repair", "refuel"})

	// Closing: the author, or the player who runs the hub.
	th.no(ben, "beacon.close", obj{"id": id}, "not-allowed")
	th.ok(ada, "beacon.close", obj{"id": id})
	th.no(ada, "beacon.close", obj{"id": id}, "not-found")
	th.ok(admin, "beacon.close", obj{"id": str(long, "id")})

	// Burnt out.
	th.pass(4 * time.Minute)
	eq(t, "still burning", len(list(th.view(cid), "beacons")), 1)
	th.pass(2 * time.Minute)
	eq(t, "burnt out", len(list(th.view(cid), "beacons")), 0)

	// A beacon for the party goes when its author leaves the party.
	pid := str(th.ok(ada, "party.invite", obj{"id": ben}), "partyId")
	th.ok(ben, "party.join", obj{"partyId": pid})
	th.ok(ada, "beacon.post", obj{"kind": "combat", "scope": "party"})
	eq(t, "the party sees it", len(list(th.view(ben), "beacons")), 1)
	eq(t, "others do not", len(list(th.view(cid), "beacons")), 0)
	th.ok(ada, "party.leave", nil)
	eq(t, "gone with its author", len(list(th.view(ben), "beacons")), 0)
	checkHub(t, th.h)
}

// ---- group finder ----------------------------------------------------------------

func TestHubGroupFinder(t *testing.T) {
	th := newHubT(t)
	admin, _, _ := th.h.Register("Owner", "", true)
	ada, ben, cid, dee := th.user("Ada"), th.user("Ben"), th.user("Cid"), th.user("Dee")
	post := obj{"activity": "mining", "title": "Quantanium run", "note": "MOLE crew", "place": "Aaron Halo", "slots": 1, "scope": "hub", "voice": true}
	change := func(k string, v any) obj {
		c := obj{}
		for key, val := range post {
			c[key] = val
		}
		c[k] = v
		return c
	}
	th.no(ada, "lfg.post", change("activity", "golf"), "bad-request")
	th.no(ada, "lfg.post", change("title", "  "), "bad-request")
	th.no(ada, "lfg.post", change("slots", 0), "bad-request")
	th.no(ada, "lfg.post", change("slots", 51), "bad-request")
	th.no(ada, "lfg.post", change("scope", "party"), "bad-request")
	th.no(ada, "lfg.post", change("scope", "org:onope"), "not-allowed")

	r := th.ok(ada, "lfg.post", post)
	id := str(r, "id")
	eq(t, "two hours unless told otherwise", int64(num(r, "until"))-th.ms(), int64(120*60_000))
	other := str(th.ok(ada, "lfg.post", change("minutes", 1)), "id")
	th.no(ada, "lfg.post", post, "limit")

	th.no(ada, "lfg.ask", obj{"id": id}, "bad-request")
	th.no(ben, "lfg.ask", obj{"id": "gnope"}, "not-found")
	th.ok(ben, "lfg.ask", obj{"id": id, "note": "I can scan"})
	th.no(ben, "lfg.ask", obj{"id": id}, "conflict")
	th.ok(cid, "lfg.ask", obj{"id": id})
	mine := byID(list(th.view(ada), "lfg"), id)
	eq(t, "the author sees who asked, first come first", field(list(mine, "asks"), "handle"), []string{"Ben", "Cid"})
	eq(t, "and their note", str(mine, "asks", 0, "note"), "I can scan")
	theirs := byID(list(th.view(ben), "lfg"), id)
	eq(t, "others do not see the asks", len(list(theirs, "asks")), 0)
	eq(t, "but know they asked", []any{yes(theirs, "asked"), str(theirs, "myAnswer")}, []any{true, ""})
	eq(t, "the author is told", noticeTexts(th.view(ada))[1], "Ben wants to join “Quantanium run”.")

	th.no(cid, "lfg.answer", obj{"id": id, "userId": ben, "accept": true}, "not-allowed")
	th.no(ada, "lfg.answer", obj{"id": id, "userId": dee, "accept": true}, "not-found")
	pid := str(th.ok(ada, "lfg.answer", obj{"id": id, "userId": ben, "accept": true}), "partyId")
	eq(t, "a party is made for the group", str(th.view(ada), "party", "name"), "Quantanium run")
	eq(t, "the accepted player is invited to it", str(th.view(ben), "partyInvites", 0, "partyId"), pid)
	eq(t, "and told", noticeTexts(th.view(ben))[0], "Ada accepted you for “Quantanium run”. You are invited to the party.")
	eq(t, "their answer", str(byID(list(th.view(ben), "lfg"), id), "myAnswer"), "yes")
	th.no(ada, "lfg.answer", obj{"id": id, "userId": ben, "accept": true}, "conflict")
	th.no(ada, "lfg.answer", obj{"id": id, "userId": cid, "accept": true}, "limit") // one seat only
	th.ok(ada, "lfg.answer", obj{"id": id, "userId": cid, "accept": false})
	eq(t, "the other one is told too", noticeTexts(th.view(cid))[0], "Ada has no room for you in “Quantanium run”.")
	th.no(dee, "lfg.ask", obj{"id": id}, "limit")
	eq(t, "seats taken", num(byID(list(th.view(dee), "lfg"), id), "accepted"), float64(1))

	th.no(ben, "lfg.close", obj{"id": id}, "not-allowed")
	th.ok(ada, "lfg.close", obj{"id": id})
	th.no(ada, "lfg.close", obj{"id": id}, "not-found")
	th.pass(14 * time.Minute)
	eq(t, "the short post is still up (15 minutes at least)", len(list(th.view(dee), "lfg")), 1)
	th.pass(2 * time.Minute)
	eq(t, "and gone after", len(list(th.view(dee), "lfg")), 0)
	th.no(ben, "lfg.ask", obj{"id": other}, "not-found")

	again := str(th.ok(ada, "lfg.post", post), "id")
	th.ok(admin, "lfg.close", obj{"id": again}) // the player who runs the hub may
	checkHub(t, th.h)
}

// ---- notices -------------------------------------------------------------------

func TestHubNotices(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	th.ok(ada, "friend.add", obj{"id": ben})
	n := th.view(ben)["notices"]
	eq(t, "unread", num(n, "unread"), float64(1))
	eq(t, "kind", str(n, "items", 0, "kind"), "friend-request")
	eq(t, "what it points at", at(n, "items", 0, "ref"), map[string]any{"type": "friend", "id": ada})
	eq(t, "when", int64(num(n, "items", 0, "at")), th.ms())
	eq(t, "the sender gets none", num(th.view(ada), "notices", "unread"), float64(0))

	th.ok(ben, "friend.answer", obj{"id": ada, "accept": true})
	th.ok(ada, "party.invite", obj{"id": ben})
	th.ok(ada, "beacon.post", obj{"kind": "rescue", "place": "Yela", "scope": "friends"})
	n = th.view(ben)["notices"]
	eq(t, "newest first", field(list(n, "items"), "kind"), []string{"beacon", "party-invite", "friend-request"})
	eq(t, "unread", num(n, "unread"), float64(3))
	th.ok(ben, "notice.read", obj{"upTo": 2})
	n = th.view(ben)["notices"]
	eq(t, "read up to the second", []float64{num(n, "unread"), num(n, "read")}, []float64{1, 2})
	th.ok(ben, "notice.read", obj{"upTo": 1}) // never goes back
	eq(t, "the mark does not go back", num(th.view(ben), "notices", "read"), float64(2))
	th.ok(ben, "notice.read", obj{"upTo": 999})
	eq(t, "a mark beyond the last one means all", num(th.view(ben), "notices", "read"), float64(3))

	// Only the newest 50 are kept.
	th.h.mu.Lock()
	for i := 0; i < maxNotices+10; i++ {
		th.h.notify(th.h.d.Users[ben], "org", fmt.Sprintf("Notice %d.", i), nil)
	}
	th.h.mu.Unlock()
	n = th.view(ben)["notices"]
	eq(t, "kept", len(list(n, "items")), maxNotices)
	eq(t, "newest on top", str(n, "items", 0, "text"), fmt.Sprintf("Notice %d.", maxNotices+9))
	eq(t, "unread counts what is kept", num(n, "unread"), float64(maxNotices))
	th.ok(ben, "notice.read", nil)
	eq(t, "all read", num(th.view(ben), "notices", "unread"), float64(0))
	th.ok(ben, "notice.clear", nil)
	n = th.view(ben)["notices"]
	eq(t, "cleared", []int{len(list(n, "items")), int(num(n, "unread"))}, []int{0, 0})
}

// ---- orgs ----------------------------------------------------------------------

func (th *hubT) dump() string {
	th.h.mu.Lock()
	defer th.h.mu.Unlock()
	b, err := json.Marshal(&th.h.d)
	if err != nil {
		th.t.Fatalf("dump: %v", err)
	}
	return string(b)
}

func with(base obj, k string, v any) obj {
	c := obj{}
	for key, val := range base {
		c[key] = val
	}
	c[k] = v
	return c
}

func TestHubOrgCreate(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	good := obj{"name": " Friday  Mining Co ", "tag": "fmc", "about": "We dig.\n\n\nTogether.", "focus": []string{"Mining", "trading", "mining"},
		"recruiting": "open", "color": "#FFAA00"}
	for _, name := range []string{"", "ab", "  x  "} {
		th.no(ada, "org.create", with(good, "name", name), "bad-request")
	}
	for _, tag := range []string{"", "A", "TOOLONG", "A-B", "A B", "ÄB"} {
		th.no(ada, "org.create", with(good, "tag", tag), "bad-request")
	}
	for _, color := range []string{"red", "#12345", "#GGGGGG", "35d0c0", "#35d0c0ff", "#35d0c0;"} {
		th.no(ada, "org.create", with(good, "color", color), "bad-request")
	}
	th.no(ada, "org.create", with(good, "focus", []string{"golf"}), "bad-request")
	th.no(ada, "org.create", with(good, "focus", []string{"mining", "salvage", "trading", "cargo"}), "bad-request")
	th.no(ada, "org.create", with(good, "recruiting", "maybe"), "bad-request")
	if len(th.h.d.Orgs) != 0 {
		t.Fatal("a refused org was made anyway")
	}

	og := str(th.ok(ada, "org.create", good), "orgId")
	o := th.orgView(ada, og)
	eq(t, "name", str(o, "name"), "Friday Mining Co")
	eq(t, "tag in capitals", str(o, "tag"), "FMC")
	eq(t, "colour in lower case", str(o, "color"), "#ffaa00")
	eq(t, "focus without doubles", at(o, "focus"), []any{"mining", "trading"})
	eq(t, "about keeps one empty line", str(o, "about"), "We dig.\n\nTogether.")
	eq(t, "the founder owns it", []any{yes(o, "my", "owner"), str(o, "my", "rankName"), str(o, "owner"), num(o, "memberCount")}, []any{true, "Leader", ada, float64(1)})
	eq(t, "the owner may do everything", at(o, "my", "perms"),
		map[string]any{"manage": true, "members": true, "announce": true, "ops": true, "diplomacy": true, "ledger": true})
	eq(t, "the ladder it starts with", field(list(o, "ranks"), "name"), []string{"Leader", "Officer", "Veteran", "Member", "Recruit"})
	eq(t, "my orgs", at(th.view(ada), "me", "orgIds"), []any{og})

	th.no(ben, "org.create", obj{"name": "friday mining co", "tag": "XX"}, "conflict")
	th.no(ben, "org.create", obj{"name": "Other name", "tag": "Fmc"}, "conflict")
	plain := str(th.ok(ben, "org.create", obj{"name": "Plain", "tag": "pl"}), "orgId")
	eq(t, "what is left out", []string{str(th.orgView(ben, plain), "recruiting"), str(th.orgView(ben, plain), "color")}, []string{"apply", hubDefaultColor})

	// Anyone on the hub can look orgs up; they see the card, not the inside.
	found := th.ok(ben, "org.search", obj{"q": "FRIDAY"})
	eq(t, "search", []any{num(found, "total"), str(found, "orgs", 0, "id"), yes(found, "orgs", 0, "mine"), str(found, "orgs", 0, "owner")}, []any{float64(1), og, false, "Ada"})
	eq(t, "search by focus", len(list(th.ok(ben, "org.search", obj{"focus": "trading"}), "orgs")), 1)
	eq(t, "search by recruiting", field(list(th.ok(ben, "org.search", obj{"recruiting": "apply"}), "orgs"), "name"), []string{"Plain"})
	card := th.ok(ben, "org.view", obj{"orgId": og})["org"].(map[string]any)
	eq(t, "card", []any{str(card, "name"), num(card, "members"), at(card, "ranks", 0), yes(card, "applied")}, []any{"Friday Mining Co", float64(1), "Leader", false})
	for _, inside := range []string{"ledger", "posts", "ops", "applications", "bans", "fleet", "motd"} {
		if _, ok := card[inside]; ok {
			t.Errorf("the public card shows %q", inside)
		}
	}
	th.no(ben, "org.view", obj{"orgId": "onope"}, "not-found")
	if th.view(ben)["org:"+og] != nil {
		t.Error("a player who is not a member gets the org's inside")
	}

	// Editing: the same rules as at the start.
	th.no(ada, "org.set", obj{"orgId": og, "name": "plain"}, "conflict")
	th.no(ada, "org.set", obj{"orgId": og, "name": "x"}, "bad-request")
	th.no(ada, "org.set", obj{"orgId": og, "color": "blue"}, "bad-request")
	th.no(ada, "org.set", obj{"orgId": og, "recruiting": "never"}, "bad-request")
	th.no(ada, "org.set", obj{"orgId": og, "focus": []string{"golf"}}, "bad-request")
	// A refused edit changes nothing, also not the fields that were fine.
	before := th.dump()
	th.no(ada, "org.set", obj{"orgId": og, "name": "A whole new name", "motd": "New", "color": "blue"}, "bad-request")
	if th.dump() != before {
		t.Error("a refused org.set changed part of the org")
	}
	th.ok(ada, "org.set", obj{"orgId": og, "name": "Friday Mining", "motd": "Dig night on Friday", "color": "#00FF00", "focus": []string{}, "recruiting": "closed"})
	o = th.orgView(ada, og)
	eq(t, "edited", []any{str(o, "name"), str(o, "motd"), str(o, "color"), len(list(o, "focus")), str(o, "recruiting"), str(o, "about")},
		[]any{"Friday Mining", "Dig night on Friday", "#00ff00", 0, "closed", "We dig.\n\nTogether."})

	// Three orgs for one player at most.
	th.ok(ada, "org.create", obj{"name": "Second", "tag": "S2"})
	th.ok(ada, "org.create", obj{"name": "Third", "tag": "T3"})
	th.no(ada, "org.create", obj{"name": "Fourth", "tag": "F4"}, "limit")
	checkHub(t, th.h)
}

// orgFix is an org with people in every position, for the permission tests.
type orgFix struct {
	th                                          *hubT
	owner, tester, low, out, invited, applicant string
	org, other                                  string
	post, op, line                              string
}

func newOrgFix(t *testing.T) *orgFix {
	th := newHubT(t)
	f := &orgFix{th: th}
	f.owner, f.tester, f.low, f.out = th.user("Owner"), th.user("Tester"), th.user("Low"), th.user("Outsider")
	f.invited, f.applicant = th.user("Invited"), th.user("Applicant")
	f.org = str(th.ok(f.owner, "org.create", obj{"name": "Test Org", "tag": "TST", "recruiting": "apply"}), "orgId")
	f.other = str(th.ok(th.user("Rival"), "org.create", obj{"name": "Rival Org", "tag": "RVL"}), "orgId")
	for _, id := range []string{f.tester, f.low} {
		th.ok(f.owner, "org.invite", obj{"orgId": f.org, "userId": id})
		th.ok(id, "org.inviteAnswer", obj{"orgId": f.org, "accept": true})
	}
	th.ok(f.owner, "org.invite", obj{"orgId": f.org, "userId": f.invited})
	th.ok(f.applicant, "org.apply", obj{"orgId": f.org, "note": "Please"})
	f.post = str(th.ok(f.owner, "org.post", obj{"orgId": f.org, "title": "Welcome"}), "id")
	f.op = str(th.ok(f.owner, "org.op", obj{"orgId": f.org, "op": obj{"title": "Dig", "start": th.ms() + 3600_000}}), "id")
	f.line = str(th.ok(f.owner, "org.ledger", obj{"orgId": f.org, "entry": obj{"kind": "in", "amount": 100}}), "id")
	return f
}

func permSet(perms []string) obj {
	p := obj{}
	for _, x := range perms {
		p[x] = true
	}
	return p
}

// ladder gives the tester a rank of their own (id r6, level 50) that holds
// exactly these permissions. "Low" stays in the lowest rank, below.
func (f *orgFix) ladder(perms []string) {
	f.th.t.Helper()
	f.th.ok(f.owner, "org.ranks", obj{"orgId": f.org, "ranks": []obj{
		{"id": "r1", "name": "Leader", "level": 100},
		{"name": "Tester", "level": 50, "perms": permSet(perms)},
		{"id": "r5", "name": "Recruit", "level": 10},
	}})
	f.th.ok(f.owner, "org.rank", obj{"orgId": f.org, "userId": f.tester, "rankId": "r6"})
}

type permCase struct {
	perm, op string
	args     obj
}

// cases lists every org operation that needs a permission, with arguments
// that go through for a member who holds it. "owner" is for the owner alone.
func (f *orgFix) cases(held []string) []permCase {
	og := f.org
	return []permCase{
		{"manage", "org.set", obj{"orgId": og, "motd": "Changed"}},
		{"manage", "org.ranks", obj{"orgId": og, "ranks": []obj{{"id": "r1", "name": "Leader", "level": 100},
			{"id": "r6", "name": "Tester", "level": 50, "perms": permSet(held)}, {"id": "r5", "name": "Recruit", "level": 10}, {"name": "Extra", "level": 5}}}},
		{"members", "org.invite", obj{"orgId": og, "userId": f.out}},
		{"members", "org.uninvite", obj{"orgId": og, "userId": f.invited}},
		{"members", "org.application", obj{"orgId": og, "userId": f.applicant, "accept": true}},
		{"members", "org.rank", obj{"orgId": og, "userId": f.low, "rankId": "r5"}},
		{"members", "org.member", obj{"orgId": og, "userId": f.low, "note": "Changed"}},
		{"members", "org.kick", obj{"orgId": og, "userId": f.low}},
		{"members", "org.ban", obj{"orgId": og, "userId": f.out, "on": true, "reason": "Changed"}},
		{"announce", "org.post", obj{"orgId": og, "title": "Changed"}},
		{"announce", "org.post", obj{"orgId": og, "id": f.post, "title": "Changed"}},
		{"announce", "org.unpost", obj{"orgId": og, "id": f.post}},
		{"ops", "org.op", obj{"orgId": og, "op": obj{"title": "Changed", "start": f.th.ms()}}},
		{"ops", "org.op", obj{"orgId": og, "op": obj{"id": f.op, "title": "Changed", "start": f.th.ms()}}},
		{"ops", "org.opRemove", obj{"orgId": og, "id": f.op}},
		{"diplomacy", "org.stance", obj{"orgId": og, "otherId": f.other, "stance": "hostile"}},
		{"ledger", "org.ledger", obj{"orgId": og, "entry": obj{"kind": "out", "amount": 99}}},
		{"ledger", "org.ledgerRemove", obj{"orgId": og, "id": f.line}},
		{"owner", "org.transfer", obj{"orgId": og, "userId": f.tester}},
		{"owner", "org.disband", obj{"orgId": og, "confirmTag": "TST"}},
	}
}

// Every permission is checked by the hub itself: a member whose rank lacks
// it is refused and nothing changes, whatever their app let them tap.
func TestHubOrgEveryPermission(t *testing.T) {
	for _, perm := range append([]string{"none"}, orgPerms...) {
		t.Run(perm, func(t *testing.T) {
			f := newOrgFix(t)
			held := []string{perm}
			if perm == "none" {
				held = nil
			}
			f.ladder(held)
			want := map[string]any{}
			for _, p := range orgPerms {
				want[p] = p == perm
			}
			eq(t, "the permissions the app is shown", at(f.th.orgView(f.tester, f.org), "my", "perms"), want)

			for _, c := range f.cases(held) {
				if c.perm == perm {
					continue
				}
				before := f.th.dump()
				f.th.no(f.tester, c.op, c.args, "not-allowed")
				if f.th.dump() != before {
					t.Errorf("%s was refused but changed something", c.op)
				}
			}
			// Without "members" the waiting lists stay hidden.
			o := f.th.orgView(f.tester, f.org)
			shown := len(list(o, "applications")) + len(list(o, "invites"))
			if perm == "members" && shown != 2 || perm != "members" && shown != 0 {
				t.Errorf("applications and invites shown to a member with %q: %d", perm, shown)
			}
			// What the rank does allow goes through.
			for _, c := range f.cases(held) {
				if c.perm == perm {
					f.th.ok(f.tester, c.op, c.args)
				}
			}
			checkHub(t, f.th.h)
		})
	}

	// Somebody who is not in the org at all.
	f := newOrgFix(t)
	f.ladder(nil)
	before := f.th.dump()
	for _, c := range f.cases(nil) {
		if c.op == "org.invite" || c.op == "org.ban" {
			c.args["userId"] = f.invited // not themselves
		}
		f.th.no(f.out, c.op, c.args, "not-allowed")
	}
	f.th.no(f.out, "org.rsvp", obj{"orgId": f.org, "opId": f.op, "answer": "yes"}, "not-allowed")
	f.th.no(f.out, "org.member", obj{"orgId": f.org, "note": "Me too"}, "not-allowed")
	f.th.no(f.out, "org.leave", obj{"orgId": f.org}, "not-allowed")
	f.th.no(f.out, "beacon.post", obj{"kind": "medical", "scope": "org:" + f.org}, "not-allowed")
	f.th.no(f.out, "lfg.post", obj{"activity": "mining", "title": "x", "slots": 1, "scope": "org:" + f.org}, "not-allowed")
	f.th.no(f.out, "org.set", obj{"orgId": "onope", "motd": "x"}, "not-found")
	if f.th.dump() != before {
		t.Error("an outsider changed the org")
	}
	// The owner can do all of it.
	for _, c := range f.cases(nil) {
		if c.perm != "owner" && c.op != "org.ranks" {
			f.th.ok(f.owner, c.op, c.args)
		}
	}
}

func ranksOf(th *hubT, uid, org string) []map[string]any {
	var out []map[string]any
	for _, r := range list(th.orgView(uid, org), "ranks") {
		out = append(out, r.(map[string]any))
	}
	return out
}

func rankNamed(ranks []map[string]any, name string) map[string]any {
	for _, r := range ranks {
		if r["name"] == name {
			return r
		}
	}
	return nil
}

func without(ranks []map[string]any, name string) []map[string]any {
	var out []map[string]any
	for _, r := range ranks {
		if r["name"] != name {
			out = append(out, r)
		}
	}
	return out
}

func TestHubOrgRanks(t *testing.T) {
	th := newHubT(t)
	owner, mgr, off, low, out := th.user("Owner"), th.user("Manager"), th.user("Officer"), th.user("Low"), th.user("Outsider")
	og := str(th.ok(owner, "org.create", obj{"name": "Test Org", "tag": "TST", "recruiting": "open"}), "orgId")
	for _, id := range []string{mgr, off, low} {
		eq(t, "an open org takes anyone", th.ok(id, "org.apply", obj{"orgId": og})["joined"], true)
	}
	// send replaces the ladder with what the view shows, after a change.
	send := func(uid string, change func(r []map[string]any) []map[string]any) (map[string]any, *hubErr) {
		return th.do(uid, "org.ranks", obj{"orgId": og, "ranks": change(ranksOf(th, owner, og))})
	}
	sendOK := func(uid string, change func(r []map[string]any) []map[string]any) {
		t.Helper()
		if _, e := send(uid, change); e != nil {
			t.Fatalf("org.ranks refused: (%s) %s", e.Code, e.Msg)
		}
	}
	sendNo := func(what, uid, code string, change func(r []map[string]any) []map[string]any) {
		t.Helper()
		before := th.dump()
		_, e := send(uid, change)
		if e == nil || e.Code != code {
			t.Errorf("%s: got %v, want %s", what, e, code)
		} else {
			plainSentence(t, e.Msg)
		}
		if th.dump() != before {
			t.Errorf("%s: refused but changed something", what)
		}
	}
	add := func(name string, level int, perms ...string) func(r []map[string]any) []map[string]any {
		return func(r []map[string]any) []map[string]any {
			return append(r, map[string]any{"name": name, "level": level, "perms": permSet(perms)})
		}
	}
	edit := func(name string, change func(r map[string]any)) func(r []map[string]any) []map[string]any {
		return func(r []map[string]any) []map[string]any {
			change(rankNamed(r, name))
			return r
		}
	}

	// The ladder as the view shows it (with its member counts) can be sent back as it is.
	sendOK(owner, func(r []map[string]any) []map[string]any { return r })
	sendOK(owner, add("Manager", 70, "manage", "announce"))
	mgrRank := str(rankNamed(ranksOf(th, owner, og), "Manager"), "id")
	eq(t, "a new rank gets the next id", mgrRank, "r6")
	th.ok(owner, "org.rank", obj{"orgId": og, "userId": mgr, "rankId": mgrRank})
	th.ok(owner, "org.rank", obj{"orgId": og, "userId": off, "rankId": "r2"})
	eq(t, "members by rank, then name", field(list(th.orgView(low, og), "members"), "handle"), []string{"Owner", "Officer", "Manager", "Low"})
	eq(t, "the member is told", noticeTexts(th.view(mgr))[0], "Your rank in [TST] Test Org is now Manager.")

	// A manager who is not the owner: only ranks below their own, and only
	// permissions they hold themselves.
	sendNo("changing your own rank", mgr, "not-allowed", edit("Manager", func(r map[string]any) { r["perms"] = permSet([]string{"manage", "announce", "ledger"}) }))
	sendNo("changing a higher rank", mgr, "not-allowed", edit("Officer", func(r map[string]any) { r["name"] = "Boss" }))
	sendNo("changing the top rank", mgr, "not-allowed", edit("Leader", func(r map[string]any) { r["name"] = "King" }))
	sendNo("handing out a permission you lack", mgr, "not-allowed", edit("Member", func(r map[string]any) { r["perms"] = permSet([]string{"ledger"}) }))
	sendNo("raising a rank above yourself", mgr, "not-allowed", edit("Member", func(r map[string]any) { r["level"] = 75 }))
	sendNo("a new rank above yourself", mgr, "not-allowed", add("Admiral", 90))
	sendNo("a new rank with a permission you lack", mgr, "not-allowed", add("Clerk", 21, "members"))
	sendNo("removing a higher rank", mgr, "not-allowed", func(r []map[string]any) []map[string]any { return without(r, "Officer") })
	sendNo("removing a rank that has members", mgr, "conflict", func(r []map[string]any) []map[string]any { return without(r, "Recruit") })
	sendOK(mgr, edit("Member", func(r map[string]any) { r["perms"] = permSet([]string{"announce"}) }))
	sendOK(mgr, add("Clerk", 20, "manage"))
	sendOK(mgr, func(r []map[string]any) []map[string]any { return without(r, "Veteran") })
	eq(t, "the ladder now", field(list(th.orgView(low, og), "ranks"), "name"), []string{"Leader", "Officer", "Manager", "Member", "Clerk", "Recruit"})
	eq(t, "Member may announce now", yes(rankNamed(ranksOf(th, owner, og), "Member"), "perms", "announce"), true)

	// The shape of a ladder, whoever sends it.
	sendNo("no top rank", owner, "not-allowed", func(r []map[string]any) []map[string]any { return without(r, "Leader") })
	sendNo("one rank", owner, "bad-request", func(r []map[string]any) []map[string]any { return r[:1] })
	sendNo("thirteen ranks", owner, "bad-request", func(r []map[string]any) []map[string]any {
		for i := 0; len(r) < maxOrgRanks+1; i++ {
			r = append(r, map[string]any{"name": fmt.Sprintf("Extra %d", i), "level": 40 + i})
		}
		return r
	})
	sendNo("a rank without a name", owner, "bad-request", edit("Member", func(r map[string]any) { r["name"] = "  " }))
	sendNo("two ranks with one name", owner, "bad-request", edit("Member", func(r map[string]any) { r["name"] = "officer" }))
	sendNo("level 0", owner, "bad-request", edit("Member", func(r map[string]any) { r["level"] = 0 }))
	sendNo("level 101", owner, "bad-request", edit("Member", func(r map[string]any) { r["level"] = 101 }))
	sendNo("two ranks on one level", owner, "bad-request", edit("Member", func(r map[string]any) { r["level"] = 80 }))
	sendNo("the same rank twice", owner, "bad-request", func(r []map[string]any) []map[string]any {
		return append(r, map[string]any{"id": "r2", "name": "Officer again", "level": 79})
	})
	sendNo("a rank above the top", owner, "bad-request", edit("Leader", func(r map[string]any) { r["level"] = 60 }))
	// The owner may rename and move the top rank. It keeps every permission.
	sendOK(owner, edit("Leader", func(r map[string]any) { r["name"], r["level"], r["perms"] = "Captain", 95, obj{} }))
	top := rankNamed(ranksOf(th, owner, og), "Captain")
	eq(t, "the top rank keeps every permission", at(top, "perms"),
		map[string]any{"manage": true, "members": true, "announce": true, "ops": true, "diplomacy": true, "ledger": true})
	eq(t, "the owner's rank", str(th.orgView(owner, og), "my", "rankName"), "Captain")

	// Handing out ranks: only below your own, only to members below you.
	th.no(mgr, "org.rank", obj{"orgId": og, "userId": low, "rankId": "r4"}, "not-allowed") // no "members" permission
	th.no(off, "org.rank", obj{"orgId": og, "userId": owner, "rankId": "r4"}, "not-allowed")
	th.no(off, "org.rank", obj{"orgId": og, "userId": mgr, "rankId": "r2"}, "not-allowed")
	th.no(off, "org.rank", obj{"orgId": og, "userId": mgr, "rankId": "r1"}, "not-allowed")
	th.no(owner, "org.rank", obj{"orgId": og, "userId": mgr, "rankId": "r1"}, "not-allowed") // the top rank is the owner's alone
	th.no(off, "org.rank", obj{"orgId": og, "userId": off, "rankId": "r4"}, "bad-request")
	th.no(off, "org.rank", obj{"orgId": og, "userId": low, "rankId": "r99"}, "not-found")
	th.no(off, "org.rank", obj{"orgId": og, "userId": out, "rankId": "r4"}, "not-found")
	th.ok(off, "org.rank", obj{"orgId": og, "userId": low, "rankId": "r4"})
	eq(t, "the new rank", str(th.orgView(low, og), "my", "rankName"), "Member")

	// Removing members: the same "below you" rule.
	th.ok(owner, "org.rank", obj{"orgId": og, "userId": low, "rankId": "r2"})
	th.no(off, "org.kick", obj{"orgId": og, "userId": low}, "not-allowed")   // same rank
	th.no(off, "org.kick", obj{"orgId": og, "userId": owner}, "not-allowed") // the owner
	th.no(off, "org.ban", obj{"orgId": og, "userId": owner, "on": true}, "not-allowed")
	th.no(off, "org.kick", obj{"orgId": og, "userId": off}, "bad-request")
	th.no(off, "org.kick", obj{"orgId": og, "userId": out}, "not-found")
	th.ok(off, "org.kick", obj{"orgId": og, "userId": mgr})
	eq(t, "the removed member is told", noticeTexts(th.view(mgr))[0], "You were removed from [TST] Test Org.")
	if th.view(mgr)["org:"+og] != nil {
		t.Error("a removed member still gets the org")
	}

	// Roles and a note: your own freely, someone else's with "members" and from above.
	th.ok(low, "org.member", obj{"orgId": og, "roles": []string{"Pilot", "pilot ", "", "Medic"}, "note": "Evenings"})
	th.no(low, "org.member", obj{"orgId": og, "roles": []string{"a", "b", "c", "d", "e"}}, "bad-request")
	th.no(low, "org.member", obj{"orgId": og, "userId": off, "note": "Hm"}, "not-allowed")
	th.ok(owner, "org.member", obj{"orgId": og, "userId": low, "note": "Good scout"})
	me := byID(list(th.orgView(off, og), "members"), low)
	eq(t, "roles and note", []any{at(me, "roles"), str(me, "note")}, []any{[]any{"Pilot", "pilot", "Medic"}, "Good scout"})
	checkHub(t, th.h)
}

func TestHubOrgJoining(t *testing.T) {
	th := newHubT(t)
	owner, ben, cid, dee, eve := th.user("Owner"), th.user("Ben"), th.user("Cid"), th.user("Dee"), th.user("Eve")
	og := str(th.ok(owner, "org.create", obj{"name": "Test Org", "tag": "TST"}), "orgId") // recruiting: apply
	apps := func() []string { return field(list(th.orgView(owner, og), "applications"), "handle") }

	th.no(ben, "org.apply", obj{"orgId": "onope"}, "not-found")
	eq(t, "apply", th.ok(ben, "org.apply", obj{"orgId": og, "note": "I mine"})["applied"], true)
	eq(t, "the owner sees it", apps(), []string{"Ben"})
	eq(t, "and is told", noticeTexts(th.view(owner))[0], "Ben applied to join [TST] Test Org.")
	eq(t, "the card says so", yes(th.ok(ben, "org.view", obj{"orgId": og}), "org", "applied"), true)
	th.ok(ben, "org.apply", obj{"orgId": og, "note": "I mine and haul"}) // again: the note is replaced
	eq(t, "the new note", str(th.orgView(owner, og), "applications", 0, "note"), "I mine and haul")
	eq(t, "no second notice", len(noticeTexts(th.view(owner))), 1)

	th.no(cid, "org.application", obj{"orgId": og, "withdraw": true}, "not-found")
	th.ok(ben, "org.application", obj{"orgId": og, "withdraw": true})
	eq(t, "withdrawn", len(apps()), 0)

	th.ok(ben, "org.apply", obj{"orgId": og})
	th.ok(owner, "org.application", obj{"orgId": og, "userId": ben, "accept": false})
	eq(t, "declined", []any{len(apps()), noticeTexts(th.view(ben))[0]}, []any{0, "Your application to [TST] Test Org was declined."})
	th.ok(ben, "org.apply", obj{"orgId": og})
	th.ok(owner, "org.application", obj{"orgId": og, "userId": ben, "accept": true})
	th.no(owner, "org.application", obj{"orgId": og, "userId": ben, "accept": true}, "not-found")
	eq(t, "accepted, in the lowest rank", []any{str(th.orgView(ben, og), "my", "rankName"), noticeTexts(th.view(ben))[0]}, []any{"Recruit", "You were accepted into [TST] Test Org."})
	th.no(ben, "org.apply", obj{"orgId": og}, "conflict")

	th.ok(owner, "org.set", obj{"orgId": og, "recruiting": "closed"})
	th.no(cid, "org.apply", obj{"orgId": og}, "not-allowed")
	th.ok(owner, "org.set", obj{"orgId": og, "recruiting": "open"})
	eq(t, "an open org takes you at once", th.ok(cid, "org.apply", obj{"orgId": og})["joined"], true)
	eq(t, "those who look after members are told", noticeTexts(th.view(owner))[0], "Cid joined [TST] Test Org.")
	th.ok(owner, "org.set", obj{"orgId": og, "recruiting": "apply"})

	// Invites.
	th.no(owner, "org.invite", obj{"orgId": og, "handle": "Nobody"}, "not-found")
	th.no(owner, "org.invite", obj{"orgId": og, "userId": ben}, "conflict")
	eq(t, "invite", th.ok(owner, "org.invite", obj{"orgId": og, "handle": "dee"})["invited"], true)
	th.no(owner, "org.invite", obj{"orgId": og, "userId": dee}, "conflict")
	inv := at(th.view(dee), "orgInvites", 0)
	eq(t, "the invite", []any{str(inv, "orgId"), str(inv, "tag"), str(inv, "from", "handle")}, []any{og, "TST", "Owner"})
	eq(t, "the invited player is told", noticeTexts(th.view(dee))[0], "Owner invited you to join [TST] Test Org.")
	eq(t, "the org lists it", field(list(th.orgView(owner, og), "invites"), "handle"), []string{"Dee"})
	th.ok(owner, "org.uninvite", obj{"orgId": og, "userId": dee})
	th.no(owner, "org.uninvite", obj{"orgId": og, "userId": dee}, "not-found")
	th.no(dee, "org.inviteAnswer", obj{"orgId": og, "accept": true}, "not-found")
	eq(t, "taken back", len(list(th.view(dee), "orgInvites")), 0)
	th.ok(owner, "org.invite", obj{"orgId": og, "userId": dee})
	th.ok(dee, "org.inviteAnswer", obj{"orgId": og, "accept": false})
	eq(t, "declined", len(list(th.orgView(owner, og), "invites")), 0)
	th.ok(owner, "org.invite", obj{"orgId": og, "userId": dee})
	eq(t, "accepted", th.ok(dee, "org.inviteAnswer", obj{"orgId": og, "accept": true})["joined"], true)
	th.no(dee, "org.inviteAnswer", obj{"orgId": og, "accept": true}, "not-found")
	// Inviting somebody who has applied is a yes to their application.
	th.ok(eve, "org.apply", obj{"orgId": og})
	eq(t, "invite of an applicant", th.ok(owner, "org.invite", obj{"orgId": og, "userId": eve})["joined"], true)
	eq(t, "members", field(list(th.orgView(owner, og), "members"), "handle"), []string{"Owner", "Ben", "Cid", "Dee", "Eve"})

	// Bans.
	th.no(owner, "org.ban", obj{"orgId": og, "userId": owner, "on": true}, "bad-request")
	th.no(owner, "org.ban", obj{"orgId": og, "userId": "unope", "on": true}, "not-found")
	th.ok(owner, "org.ban", obj{"orgId": og, "userId": cid, "on": true, "reason": "Stole the ore"})
	if th.view(cid)["org:"+og] != nil || noticeTexts(th.view(cid))[0] != "You were removed from [TST] Test Org." {
		t.Error("a banned member is still in, or was not told")
	}
	ban := at(th.orgView(owner, og), "bans", 0)
	eq(t, "the ban list", []string{str(ban, "handle"), str(ban, "reason"), str(ban, "by")}, []string{"Cid", "Stole the ore", "Owner"})
	eq(t, "hidden from members without the permission", len(list(th.orgView(ben, og), "bans")), 0)
	th.no(cid, "org.apply", obj{"orgId": og}, "not-allowed")
	th.no(owner, "org.invite", obj{"orgId": og, "userId": cid}, "not-allowed")
	th.ok(owner, "org.ban", obj{"orgId": og, "userId": cid, "on": false})
	th.no(owner, "org.ban", obj{"orgId": og, "userId": cid, "on": false}, "not-found")
	th.ok(cid, "org.apply", obj{"orgId": og})

	// A player in three orgs cannot join a fourth.
	fay := th.user("Fay")
	for i := 0; i < maxOrgsPerUser; i++ {
		th.ok(fay, "org.create", obj{"name": fmt.Sprintf("Fay's org %d", i), "tag": fmt.Sprintf("FAY%d", i)})
	}
	th.no(fay, "org.apply", obj{"orgId": og}, "limit")
	th.ok(owner, "org.invite", obj{"orgId": og, "userId": fay})
	th.no(fay, "org.inviteAnswer", obj{"orgId": og, "accept": true}, "limit")

	// Leaving.
	th.ok(ben, "org.leave", obj{"orgId": og})
	th.no(ben, "org.leave", obj{"orgId": og}, "not-allowed")
	eq(t, "left", field(list(th.orgView(owner, og), "members"), "handle"), []string{"Owner", "Dee", "Eve"})
	eq(t, "no org left for Ben", at(th.view(ben), "me", "orgIds"), []any{})
	checkHub(t, th.h)
}

func TestHubOrgContent(t *testing.T) {
	th := newHubT(t)
	owner, ben, cid := th.user("Owner"), th.user("Ben"), th.user("Cid")
	og := str(th.ok(owner, "org.create", obj{"name": "Test Org", "tag": "TST", "recruiting": "open"}), "orgId")
	th.ok(ben, "org.apply", obj{"orgId": og})
	th.ok(cid, "org.apply", obj{"orgId": og})
	th.ok(ben, "notice.clear", nil)

	// Announcements.
	th.no(owner, "org.post", obj{"orgId": og, "title": " "}, "bad-request")
	first := str(th.ok(owner, "org.post", obj{"orgId": og, "title": "Dig night", "text": "Bring a MOLE.\nAnd snacks."}), "id")
	eq(t, "members are told", noticeTexts(th.view(ben)), []string{"New announcement in [TST] Test Org: Dig night"})
	second := str(th.ok(owner, "org.post", obj{"orgId": og, "title": "Rules"}), "id")
	eq(t, "newest first", field(list(th.orgView(ben, og), "posts"), "title"), []string{"Rules", "Dig night"})
	th.no(owner, "org.post", obj{"orgId": og, "id": "nnope", "title": "x"}, "not-found")
	// An edit can send the post back the way the view shows it.
	shown := byID(list(th.orgView(owner, og), "posts"), first)
	shown["orgId"], shown["pin"], shown["title"] = og, true, "Dig night (moved)"
	eq(t, "an edit keeps the id", str(th.ok(owner, "org.post", shown), "id"), first)
	p := at(th.orgView(ben, og), "posts", 0)
	eq(t, "pinned first, text kept", []any{str(p, "title"), str(p, "text"), yes(p, "pin"), str(p, "by", "handle")}, []any{"Dig night (moved)", "Bring a MOLE.\nAnd snacks.", true, "Owner"})
	eq(t, "an edit is not announced again", len(noticeTexts(th.view(ben))), 2)
	for i := 0; i < maxOrgPosts+5; i++ {
		th.ok(owner, "org.post", obj{"orgId": og, "title": fmt.Sprintf("Post %d", i)})
	}
	posts := list(th.orgView(ben, og), "posts")
	eq(t, "posts kept", len(posts), maxOrgPosts)
	if byID(posts, first) == nil || byID(posts, second) != nil {
		t.Error("the oldest post that is not pinned should go first; the pinned one stays")
	}
	th.ok(owner, "org.unpost", obj{"orgId": og, "id": first})
	th.no(owner, "org.unpost", obj{"orgId": og, "id": first}, "not-found")

	// The calendar.
	start := th.ms() + 2*3600_000
	op := obj{"title": "Friday scouting", "kind": "Mining", "start": start, "place": "Aaron Halo", "brief": "Two scouts ahead.\n\n\nThen the MOLE.",
		"slots": []obj{{"role": "Scout", "count": 1}, {"role": "Miner", "count": 2}, {"role": " ", "count": 3}}}
	const year = int64(365 * 24 * 3600 * 1000)
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "title", "")}, "bad-request")
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "start", th.ms()+3*year)}, "bad-request")
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "start", th.ms()-2*year)}, "bad-request")
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "minutes", 5)}, "bad-request")
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "minutes", 24*60+1)}, "bad-request")
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "slots", []obj{{"role": "Scout", "count": 1}, {"role": "scout", "count": 1}})}, "bad-request")
	manySlots := []obj{}
	for i := 0; i < 13; i++ {
		manySlots = append(manySlots, obj{"role": fmt.Sprintf("Role %d", i), "count": 1})
	}
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "slots", manySlots)}, "bad-request")
	th.ok(cid, "notice.clear", nil)
	opID := str(th.ok(owner, "org.op", obj{"orgId": og, "op": op}), "id")
	eq(t, "members are told", noticeTexts(th.view(cid)), []string{"New operation in [TST] Test Org: Friday scouting"})
	shownOp := func(uid string) map[string]any { return byID(list(th.orgView(uid, og), "ops"), opID) }
	o := shownOp(ben)
	eq(t, "the operation", []any{str(o, "title"), num(o, "minutes"), str(o, "brief"), field(list(o, "slots"), "role"), o["my"]},
		[]any{"Friday scouting", float64(120), "Two scouts ahead.\n\nThen the MOLE.", []string{"Scout", "Miner"}, nil})

	th.no(ben, "org.rsvp", obj{"orgId": og, "opId": opID, "answer": "perhaps"}, "bad-request")
	th.no(ben, "org.rsvp", obj{"orgId": og, "opId": "enope", "answer": "yes"}, "not-found")
	th.no(ben, "org.rsvp", obj{"orgId": og, "opId": opID, "answer": "yes", "role": "Cook"}, "bad-request")
	th.ok(ben, "org.rsvp", obj{"orgId": og, "opId": opID, "answer": "yes", "role": "scout"})
	th.no(cid, "org.rsvp", obj{"orgId": og, "opId": opID, "answer": "yes", "role": "Scout"}, "limit") // the one seat is taken
	th.ok(cid, "org.rsvp", obj{"orgId": og, "opId": opID, "answer": "maybe", "role": "Scout"})
	th.ok(owner, "org.rsvp", obj{"orgId": og, "opId": opID, "answer": "no", "role": "Miner"})
	o = shownOp(ben)
	eq(t, "counts", []float64{num(o, "yes"), num(o, "maybe"), num(o, "no")}, []float64{1, 1, 1})
	eq(t, "seats taken", []float64{num(o, "slots", 0, "taken"), num(o, "slots", 1, "taken")}, []float64{1, 0})
	eq(t, "my answer", o["my"], map[string]any{"answer": "yes", "role": "Scout"})
	eq(t, "a no keeps no role", str(byID(list(o, "rsvps"), owner), "role"), "")
	th.ok(owner, "org.rsvp", obj{"orgId": og, "opId": opID, "answer": "none"})
	eq(t, "an answer taken back", len(list(shownOp(ben), "rsvps")), 2)

	// An edit can send the operation back the way the view shows it.
	th.ok(ben, "notice.clear", nil)
	th.ok(cid, "notice.clear", nil)
	edited := shownOp(owner)
	edited["start"] = start + 3600_000
	edited["slots"] = list(edited, "slots")[1:] // the Scout seats go
	eq(t, "an edit keeps the id", str(th.ok(owner, "org.op", obj{"orgId": og, "op": edited}), "id"), opID)
	eq(t, "those who said yes or maybe are told about the new time", [][]string{noticeTexts(th.view(ben)), noticeTexts(th.view(cid))},
		[][]string{{"“Friday scouting” in [TST] Test Org was moved to a new time."}, {"“Friday scouting” in [TST] Test Org was moved to a new time."}})
	eq(t, "an answer for a seat that is gone stays, without the seat", shownOp(ben)["my"], map[string]any{"answer": "yes", "role": ""})
	th.no(owner, "org.op", obj{"orgId": og, "op": with(op, "id", "enope")}, "not-found")
	th.ok(owner, "org.opRemove", obj{"orgId": og, "id": opID})
	th.no(owner, "org.opRemove", obj{"orgId": og, "id": opID}, "not-found")
	eq(t, "and about the cancelling", noticeTexts(th.view(ben))[0], "“Friday scouting” in [TST] Test Org was cancelled.")
	// A finished operation stays for 30 days.
	th.ok(owner, "org.op", obj{"orgId": og, "op": obj{"title": "Last week", "start": th.ms() - 3600_000, "minutes": 60}})
	th.pass(hubOldOpKeep - time.Hour)
	eq(t, "still listed", len(list(th.orgView(ben, og), "ops")), 1)
	th.pass(2 * time.Hour)
	eq(t, "dropped after 30 days", len(list(th.orgView(ben, og), "ops")), 0)

	// The ledger.
	th.no(owner, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "gift", "amount": 5}}, "bad-request")
	for _, amount := range []int64{0, -5, 1_000_000_000_001} {
		th.no(owner, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "in", "amount": amount}}, "bad-request")
	}
	th.no(owner, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "in", "amount": 1.5}}, "bad-request")
	th.ok(owner, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "in", "amount": 1000, "what": "Quantanium", "who": "Ben"}})
	out := th.ok(owner, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "out", "amount": 250, "what": "Fuel"}})
	eq(t, "balance", num(out, "balance"), float64(750))
	l := th.orgView(ben, og)["ledger"]
	eq(t, "the ledger, newest first", []any{num(l, "balance"), field(list(l, "lines"), "what"), str(l, "lines", 1, "who"), str(l, "lines", 0, "by")},
		[]any{float64(750), []string{"Fuel", "Quantanium"}, "Ben", "Owner"})
	eq(t, "a removed line", num(th.ok(owner, "org.ledgerRemove", obj{"orgId": og, "id": str(out, "id")}), "balance"), float64(1000))
	th.no(owner, "org.ledgerRemove", obj{"orgId": og, "id": str(out, "id")}, "not-found")
	for i := 0; i < maxOrgLedger+10; i++ {
		th.ok(owner, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "in", "amount": 1}})
	}
	l = th.orgView(ben, og)["ledger"]
	eq(t, "old lines fold into the balance", []any{len(list(l, "lines")), num(l, "balance")}, []any{maxOrgLedger, float64(1000 + maxOrgLedger + 10)})

	// The fleet: what members listed, counted.
	th.ok(owner, "me.ships", obj{"ships": []string{"MOLE", "Prospector"}})
	th.ok(ben, "me.ships", obj{"ships": []string{"MOLE", "Gladius"}})
	fleet := list(th.orgView(cid, og), "fleet")
	eq(t, "fleet", []any{field(fleet, "ship"), num(fleet[0], "count"), at(fleet[0], "owners")},
		[]any{[]string{"MOLE", "Gladius", "Prospector"}, float64(2), []any{"Ben", "Owner"}})
	checkHub(t, th.h)
}

func TestHubOrgDiplomacy(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	a := str(th.ok(ada, "org.create", obj{"name": "Test Org", "tag": "TST"}), "orgId")
	b := str(th.ok(ben, "org.create", obj{"name": "Rival Org", "tag": "RVL"}), "orgId")
	th.no(ada, "org.stance", obj{"orgId": a, "otherId": a, "stance": "ally"}, "not-found")
	th.no(ada, "org.stance", obj{"orgId": a, "otherId": "onope", "stance": "ally"}, "not-found")
	th.no(ada, "org.stance", obj{"orgId": a, "otherId": b, "stance": "frenemy"}, "bad-request")
	th.ok(ada, "org.stance", obj{"orgId": a, "otherId": b, "stance": "hostile", "note": "They took our rock"})
	eq(t, "the other org is told", noticeTexts(th.view(ben)), []string{"[TST] Test Org now lists your org [RVL] Rival Org as hostile."})
	d := at(th.orgView(ada, a), "diplomacy", 0)
	eq(t, "ours", []any{str(d, "org", "tag"), str(d, "ours", "stance"), str(d, "ours", "note"), d.(map[string]any)["theirs"]}, []any{"RVL", "hostile", "They took our rock", nil})
	d = at(th.orgView(ben, b), "diplomacy", 0)
	eq(t, "theirs: the stance, not the note", []any{str(d, "org", "tag"), d.(map[string]any)["ours"], str(d, "theirs", "stance"), at(d, "theirs", "note")}, []any{"TST", nil, "hostile", nil})
	th.ok(ada, "org.stance", obj{"orgId": a, "otherId": b, "stance": "hostile", "note": "Still"})
	eq(t, "the same stance again is not news", len(noticeTexts(th.view(ben))), 1)
	th.ok(ada, "org.stance", obj{"orgId": a, "otherId": b, "stance": "none"})
	eq(t, "taken back", len(list(th.orgView(ada, a), "diplomacy"))+len(list(th.orgView(ben, b), "diplomacy")), 0)
}

func TestHubOrgEnding(t *testing.T) {
	th := newHubT(t)
	owner, ben, cid, dee, rival := th.user("Owner"), th.user("Ben"), th.user("Cid"), th.user("Dee"), th.user("Rival")
	og := str(th.ok(owner, "org.create", obj{"name": "Test Org", "tag": "TST", "recruiting": "open"}), "orgId")
	other := str(th.ok(rival, "org.create", obj{"name": "Rival Org", "tag": "RVL"}), "orgId")
	th.ok(ben, "org.apply", obj{"orgId": og})
	th.ok(cid, "org.apply", obj{"orgId": og})

	th.no(owner, "org.leave", obj{"orgId": og}, "not-allowed") // an org needs its owner
	th.no(ben, "org.transfer", obj{"orgId": og, "userId": cid}, "not-allowed")
	th.no(owner, "org.transfer", obj{"orgId": og, "userId": dee}, "not-found")
	th.no(owner, "org.transfer", obj{"orgId": og, "userId": owner}, "not-found")
	th.ok(owner, "org.transfer", obj{"orgId": og, "userId": ben})
	o := th.orgView(ben, og)
	eq(t, "the new owner", []any{yes(o, "my", "owner"), str(o, "my", "rankName"), noticeTexts(th.view(ben))[0]}, []any{true, "Leader", "You now own [TST] Test Org."})
	eq(t, "the old owner steps down one rank", []any{yes(th.orgView(owner, og), "my", "owner"), str(th.orgView(owner, og), "my", "rankName")}, []any{false, "Officer"})
	th.no(owner, "org.disband", obj{"orgId": og, "confirmTag": "TST"}, "not-allowed")

	// When the owner's account goes, the highest-ranked member takes over.
	th.ok(ben, "me.delete", obj{"confirm": true})
	eq(t, "the heir", []any{yes(th.orgView(owner, og), "my", "owner"), str(th.orgView(owner, og), "my", "rankName")}, []any{true, "Leader"})

	// Disbanding takes everything that pointed at the org.
	th.ok(owner, "org.invite", obj{"orgId": og, "userId": dee})
	th.ok(rival, "org.stance", obj{"orgId": other, "otherId": og, "stance": "ally"})
	th.ok(cid, "beacon.post", obj{"kind": "crew", "scope": "org:" + og})
	th.ok(cid, "lfg.post", obj{"activity": "mining", "title": "Org run", "slots": 2, "scope": "org:" + og})
	b := at(th.view(owner), "beacons", 0)
	eq(t, "a post for the org names it", []string{str(b, "scope"), str(b, "scopeName")}, []string{"org:" + og, "[TST] Test Org"})
	eq(t, "others do not see it", len(list(th.view(rival), "beacons"))+len(list(th.view(rival), "lfg")), 0)
	th.no(cid, "org.disband", obj{"orgId": og, "confirmTag": "TST"}, "not-allowed")
	th.no(owner, "org.disband", obj{"orgId": og}, "bad-request")
	th.no(owner, "org.disband", obj{"orgId": og, "confirmTag": "RVL"}, "bad-request")
	th.ok(owner, "org.disband", obj{"orgId": og, "confirmTag": " tst "})
	eq(t, "members are told", noticeTexts(th.view(cid))[0], "[TST] Test Org was disbanded.")
	if th.h.d.Orgs[og] != nil || len(list(th.view(dee), "orgInvites")) != 0 || len(list(th.orgView(rival, other), "diplomacy")) != 0 ||
		len(th.h.d.Beacons)+len(th.h.d.LFG) != 0 || len(list(th.view(cid), "me", "orgIds")) != 0 {
		t.Error("a disbanded org left something behind")
	}

	// Leaving an org also takes your posts that were for that org only.
	th.ok(cid, "org.create", obj{"name": "Cid and co", "tag": "CID", "recruiting": "open"})
	cidOrg := th.h.d.Users[cid].Orgs[0]
	th.ok(dee, "org.apply", obj{"orgId": cidOrg})
	th.ok(dee, "beacon.post", obj{"kind": "crew", "scope": "org:" + cidOrg})
	th.ok(dee, "org.leave", obj{"orgId": cidOrg})
	eq(t, "the leaver's org beacon", len(th.h.d.Beacons), 0)
	// The last one out closes the org.
	eq(t, "an owner alone may leave", th.ok(cid, "org.leave", obj{"orgId": cidOrg})["disbanded"], true)
	if th.h.d.Orgs[cidOrg] != nil {
		t.Error("an org without members is still there")
	}
	// An owner with nobody to take over: the org goes with the account.
	th.ok(rival, "me.delete", obj{"confirm": true})
	if len(th.h.d.Orgs) != 0 {
		t.Error("an org whose only member deleted their account is still there")
	}
	checkHub(t, th.h)
}

// ---- what is stored fits together -----------------------------------------------

// hubProblems lists what does not fit together in the data a hub holds: links
// known to one side only, members who are not there, and the like. With views
// it also builds what every player would be shown, which must never fail.
func hubProblems(h *hubService, views bool) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	bad := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }
	d := &h.d
	if d.Users == nil || d.Parties == nil || d.Orgs == nil {
		return []string{"a table of the hub is missing"}
	}
	if d.Registration != "open" && d.Registration != "closed" {
		bad("registration is %q", d.Registration)
	}
	if d.Name == "" || d.Name != cleanText(d.Name, 40) || d.Motd != cleanText(d.Motd, 200) {
		bad("the hub's name or message is not clean: %q, %q", d.Name, d.Motd)
	}
	if d.Admin != "" && d.Users[d.Admin] == nil {
		bad("the admin %s is not a player", d.Admin)
	}
	handles := map[string]string{}
	for _, id := range sortedKeys(d.Users) {
		u := d.Users[id]
		if u == nil || u.ID != id {
			bad("player %s is stored wrongly", id)
			continue
		}
		low := strings.ToLower(u.Handle)
		if !reHandle.MatchString(u.Handle) {
			bad("player %s has the handle %q", id, u.Handle)
		}
		if other, twice := handles[low]; twice {
			bad("players %s and %s share the handle %q", other, id, u.Handle)
		}
		handles[low] = id
		if h.byHandle[low] != id {
			bad("the handle %q does not lead to player %s", u.Handle, id)
		}
		if !oneOf(u.Status, hubStatuses) {
			bad("player %s has the status %q", id, u.Status)
		}
		if u.Friends == nil || u.ReqIn == nil || u.ReqOut == nil || u.Blocked == nil || u.PartyInv == nil || u.OrgInv == nil {
			bad("player %s has a table missing", id)
			continue
		}
		for f := range u.Friends {
			x := d.Users[f]
			if x == nil || f == id {
				bad("player %s has the friend %s", id, f)
			} else if _, ok := x.Friends[id]; !ok {
				bad("%s has the friend %s, but not the other way round", id, f)
			} else if blockedEither(u, x) {
				bad("%s and %s are friends and blocked at once", id, f)
			}
		}
		for f := range u.ReqOut {
			x := d.Users[f]
			if x == nil || f == id {
				bad("player %s asked %s to be friends", id, f)
				continue
			}
			if _, ok := x.ReqIn[id]; !ok {
				bad("the request from %s to %s is known to the sender only", id, f)
			}
			if _, ok := u.Friends[f]; ok {
				bad("%s asked %s, who is a friend already", id, f)
			}
			if blockedEither(u, x) {
				bad("a request is open between %s and %s, who are blocked", id, f)
			}
		}
		for f := range u.ReqIn {
			if x := d.Users[f]; x == nil || f == id {
				bad("player %s was asked by %s", id, f)
			} else if _, ok := x.ReqOut[id]; !ok {
				bad("the request from %s to %s is known to the receiver only", f, id)
			}
		}
		for b := range u.Blocked {
			if d.Users[b] == nil || b == id {
				bad("player %s blocks %s", id, b)
			}
		}
		if u.Party != "" {
			if p := d.Parties[u.Party]; p == nil || !memberIn(p.Members, id) {
				bad("player %s is in party %s, which does not have them", id, u.Party)
			}
		}
		for pid := range u.PartyInv {
			if p := d.Parties[pid]; p == nil {
				bad("player %s is invited to party %s, which is gone", id, pid)
			} else if _, ok := p.Invited[id]; !ok {
				bad("the invite of %s to party %s is known to the player only", id, pid)
			}
		}
		in := map[string]bool{}
		for _, oid := range u.Orgs {
			if o := d.Orgs[oid]; o == nil || o.Members[id] == nil || in[oid] {
				bad("player %s lists org %s wrongly", id, oid)
			}
			in[oid] = true
		}
		if len(u.Orgs) > maxOrgsPerUser {
			bad("player %s is in %d orgs", id, len(u.Orgs))
		}
		for oid := range u.OrgInv {
			if o := d.Orgs[oid]; o == nil {
				bad("player %s is invited to org %s, which is gone", id, oid)
			} else if _, ok := o.Invited[id]; !ok {
				bad("the invite of %s to org %s is known to the player only", id, oid)
			}
		}
		if len(u.Notices) > maxNotices || u.NoticeRead > u.NoticeSeq || u.NoticeRead < 0 {
			bad("player %s: %d notices, read up to %d of %d", id, len(u.Notices), u.NoticeRead, u.NoticeSeq)
		}
		for _, n := range u.Notices {
			if n.ID > u.NoticeSeq {
				bad("player %s has notice %d, beyond the last number given out (%d)", id, n.ID, u.NoticeSeq)
			}
		}
	}
	if len(h.byHandle) != len(d.Users) {
		bad("%d handles are on file for %d players", len(h.byHandle), len(d.Users))
	}
	for _, id := range sortedKeys(d.Parties) {
		p := d.Parties[id]
		if p == nil || p.ID != id {
			bad("party %s is stored wrongly", id)
			continue
		}
		if len(p.Members) == 0 || len(p.Members) > maxPartySize || p.Code == "" || len(p.Chat) > maxPartyChat {
			bad("party %s: %d members, code %q, %d lines of chat", id, len(p.Members), p.Code, len(p.Chat))
		}
		in := map[string]bool{}
		for _, m := range p.Members {
			if m == nil {
				bad("party %s has an empty place", id)
				continue
			}
			if x := d.Users[m.ID]; x == nil || x.Party != id || in[m.ID] {
				bad("party %s has the member %s, who is not (only) there", id, m.ID)
			}
			in[m.ID] = true
		}
		if !in[p.Leader] {
			bad("party %s is led by %s, who is not in it", id, p.Leader)
		}
		for uid := range p.Invited {
			if x := d.Users[uid]; x == nil || in[uid] {
				bad("party %s has an invite for %s", id, uid)
			} else if _, ok := x.PartyInv[id]; !ok {
				bad("the invite of %s to party %s is known to the party only", uid, id)
			}
		}
		if p.Ready != nil {
			for uid := range p.Ready.Answers {
				if !in[uid] {
					bad("party %s has a ready answer from %s, who is not in it", id, uid)
				}
			}
		}
	}
	for _, b := range d.Beacons {
		if b == nil || d.Users[b.By] == nil {
			bad("a beacon has nobody behind it")
			continue
		}
		for uid := range b.Replies {
			if d.Users[uid] == nil {
				bad("beacon %s has an answer from %s, who is gone", b.ID, uid)
			}
		}
	}
	for _, l := range d.LFG {
		if l == nil || d.Users[l.By] == nil {
			bad("a group post has nobody behind it")
			continue
		}
		for uid, ask := range l.Asks {
			if ask == nil || d.Users[uid] == nil {
				bad("group post %s has an ask from %s, who is gone", l.ID, uid)
			}
		}
	}
	for _, id := range sortedKeys(d.Orgs) {
		o := d.Orgs[id]
		if o == nil || o.ID != id {
			bad("org %s is stored wrongly", id)
			continue
		}
		if !ranksUsable(o.Ranks) || o.Members == nil || o.Applied == nil || o.Invited == nil || o.Bans == nil || o.Stances == nil {
			bad("org %s has ranks that cannot be used, or a table missing", id)
			continue
		}
		top := o.top()
		if len(o.Members) == 0 || len(o.Members) > maxOrgMembers || o.Members[o.Owner] == nil {
			bad("org %s has %d members and the owner %s", id, len(o.Members), o.Owner)
		}
		if !reOrgTag.MatchString(o.Tag) || !reColor.MatchString(o.Color) || !oneOf(o.Recruiting, orgRecruiting) {
			bad("org %s: tag %q, colour %q, recruiting %q", id, o.Tag, o.Color, o.Recruiting)
		}
		for uid, m := range o.Members {
			x := d.Users[uid]
			if m == nil || x == nil || m.ID != uid || !x.inOrg(id) {
				bad("org %s has the member %s, who does not know of it", id, uid)
				continue
			}
			if o.rank(m.Rank) == nil {
				bad("member %s of org %s has the rank %q, which the org does not have", uid, id, m.Rank)
			}
			if (m.Rank == top.ID) != (uid == o.Owner) {
				bad("org %s: %s holds the rank %s, and the owner is %s", id, uid, m.Rank, o.Owner)
			}
		}
		for uid, a := range o.Applied {
			if a == nil || d.Users[uid] == nil || o.Members[uid] != nil || o.Bans[uid] != nil {
				bad("org %s has an application from %s, who cannot apply", id, uid)
			}
		}
		for uid := range o.Invited {
			if x := d.Users[uid]; x == nil || o.Members[uid] != nil || o.Bans[uid] != nil {
				bad("org %s has an invite for %s, who cannot be invited", id, uid)
			} else if _, ok := x.OrgInv[id]; !ok {
				bad("the invite of %s to org %s is known to the org only", uid, id)
			}
		}
		for uid, b := range o.Bans {
			if b == nil || d.Users[uid] == nil || o.Members[uid] != nil {
				bad("org %s bans %s, who is gone or a member", id, uid)
			}
		}
		for _, p := range o.Posts {
			if p == nil {
				bad("org %s has an empty post", id)
			}
		}
		for _, l := range o.Ledger {
			if l == nil {
				bad("org %s has an empty ledger line", id)
			}
		}
		for _, op := range o.Ops {
			if op == nil || op.RSVP == nil {
				bad("org %s has an operation that is stored wrongly", id)
				continue
			}
			for uid, r := range op.RSVP {
				if r == nil || o.Members[uid] == nil {
					bad("operation %s of org %s has an answer from %s, who is not a member", op.ID, id, uid)
				}
			}
		}
		for other, s := range o.Stances {
			if s == nil || other == id || d.Orgs[other] == nil {
				bad("org %s has a stance towards %s", id, other)
			}
		}
		if len(o.Posts) > maxOrgPosts || len(o.Ops) > maxOrgOps || len(o.Ledger) > maxOrgLedger || len(o.Ranks) > maxOrgRanks ||
			len(o.Applied) > maxOrgWaiting || len(o.Invited) > maxOrgWaiting || len(o.Bans) > maxOrgBans || len(o.Stances) > maxOrgStances {
			bad("org %s holds more than an org may", id)
		}
	}
	if views {
		for _, id := range sortedKeys(d.Users) {
			if u := d.Users[id]; u != nil {
				if _, err := json.Marshal(h.partsFor(u)); err != nil {
					bad("what %s would be shown cannot be put together: %v", id, err)
				}
			}
		}
	}
	return out
}

func checkHub(t *testing.T, h *hubService) {
	t.Helper()
	for _, p := range hubProblems(h, true) {
		t.Errorf("hub data: %s", p)
	}
}

// hubTOn puts a hub that already exists (one read from a file, say) under test.
func hubTOn(t *testing.T, h *hubService) *hubT {
	th := &hubT{t: t, h: h, now: time.UnixMilli(1_800_000_000_000)}
	h.mu.Lock()
	h.clock = th.clock
	h.opLimit, h.pollLimit = nil, nil
	if h.d.Code == "" {
		h.d.Code = testCode
	}
	h.mu.Unlock()
	return th
}

// openHubT opens the hub kept in a file. Call t.TempDir before it, so that
// the hub is closed before the folder is cleared away.
func openHubT(t *testing.T, path string) *hubT {
	t.Helper()
	h, err := openHubService(path)
	if err != nil {
		t.Fatalf("open %s: %v", path, err)
	}
	t.Cleanup(h.Close)
	return hubTOn(t, h)
}

// poll asks for a player's state the way their helper does, without waiting.
func (th *hubT) poll(uid string, have map[string]string) hubStateAnswer {
	th.t.Helper()
	ans, e := th.h.pollState(context.Background(), uid, have, 0)
	if e != nil {
		th.t.Fatalf("state of %s: (%s) %s", uid, e.Code, e.Msg)
	}
	return ans
}

// held is how many questions a player's helpers have open right now.
func (th *hubT) held(uid string) int {
	th.h.mu.Lock()
	defer th.h.mu.Unlock()
	return th.h.polls[uid]
}

func strs(l []any) []string {
	out := []string{}
	for _, x := range l {
		s, _ := x.(string)
		out = append(out, s)
	}
	return out
}

// fillHub makes a small world with a bit of everything in it. It returns the
// players: Ada (who runs the hub), Ben, Cid, Dee and Eve.
func fillHub(th *hubT) []string {
	th.t.Helper()
	ada, _, e := th.h.Register("Ada", "", true)
	if e != nil {
		th.t.Fatalf("register Ada: %s", e.Msg)
	}
	ben, cid, dee, eve := th.user("Ben"), th.user("Cid"), th.user("Dee"), th.user("Eve")
	th.ok(ada, "admin.set", obj{"name": "Friday crew", "motd": "Dig night on Friday"})
	th.ok(ada, "me.set", obj{"display": "Ada L.", "status": "busy", "activity": "Mining", "place": "Aaron Halo", "ship": "MOLE", "bio": "Line one\nLine two", "open": true})
	th.ok(ada, "me.ships", obj{"ships": []string{"MOLE", "Prospector"}})
	th.befriend(ada, ben)
	th.befriend(ada, cid)
	th.ok(dee, "friend.add", obj{"id": ada})
	th.ok(ben, "block.set", obj{"id": eve, "on": true})

	th.ok(ada, "party.create", obj{"name": "Dig night"})
	th.ok(ada, "party.set", obj{"objective": "Quantanium", "rally": "ARC-L1", "voice": "Channel 3", "open": true})
	th.ok(ada, "party.invite", obj{"id": ben})
	th.ok(ben, "party.join", obj{"partyId": str(th.view(ada), "party", "id")})
	th.ok(ada, "party.invite", obj{"id": cid})
	th.ok(ben, "party.me", obj{"role": "Gunner", "squad": "Alpha", "note": "Back at nine"})
	th.ok(ada, "party.say", obj{"text": "Undocking in five"})
	th.ok(ada, "party.ready", obj{"start": true})
	th.ok(ben, "party.ready", obj{"answer": true})

	beacon := th.ok(ben, "beacon.post", obj{"kind": "medical", "place": "Daymar", "note": "In the bunker", "scope": "friends"})
	th.ok(ada, "beacon.respond", obj{"id": str(beacon, "id"), "state": "coming"})
	post := th.ok(ada, "lfg.post", obj{"activity": "mining", "title": "Rocks tonight", "slots": 2, "scope": "hub"})
	th.ok(dee, "lfg.ask", obj{"id": str(post, "id"), "note": "I can scan"})

	og := str(th.ok(ada, "org.create", obj{"name": "Friday Mining Co", "tag": "FMC"}), "orgId")
	th.ok(ada, "org.set", obj{"orgId": og, "recruiting": "apply", "motd": "Dig night on Friday", "focus": []string{"mining"}})
	th.ok(ada, "org.invite", obj{"orgId": og, "userId": ben})
	th.ok(ben, "org.inviteAnswer", obj{"orgId": og, "accept": true})
	th.ok(ada, "org.rank", obj{"orgId": og, "userId": ben, "rankId": "r2"})
	th.ok(ada, "org.invite", obj{"orgId": og, "userId": cid})
	th.ok(dee, "org.apply", obj{"orgId": og, "note": "I mine and haul"})
	th.ok(ada, "org.ban", obj{"orgId": og, "userId": eve, "on": true, "reason": "Stole the ore"})
	th.ok(ada, "org.post", obj{"orgId": og, "title": "Dig night", "text": "Bring a MOLE.\nAnd snacks."})
	op := str(th.ok(ada, "org.op", obj{"orgId": og, "op": obj{"title": "Halo run", "start": th.ms() + 3600_000, "minutes": 120,
		"slots": []obj{{"role": "Pilot", "count": 2}}}}), "id")
	th.ok(ben, "org.rsvp", obj{"orgId": og, "opId": op, "answer": "yes", "role": "Pilot"})
	th.ok(ada, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "in", "amount": 1000, "what": "Quantanium", "who": "Ben"}})
	th.ok(ada, "org.member", obj{"orgId": og, "roles": []string{"Pilot"}, "note": "Runs the place"})
	other := str(th.ok(eve, "org.create", obj{"name": "Evening Haulers", "tag": "EVE"}), "orgId")
	th.ok(ada, "org.stance", obj{"orgId": og, "otherId": other, "stance": "friendly", "note": "Good people"})
	return []string{ada, ben, cid, dee, eve}
}

func TestHubFilledWorldFitsTogether(t *testing.T) {
	th := newHubT(t)
	ids := fillHub(th)
	checkHub(t, th.h)
	th.pass(2 * time.Hour) // beacons, group posts and the ready check run out
	checkHub(t, th.h)
	for _, id := range ids {
		th.ok(id, "me.delete", obj{"confirm": true})
		checkHub(t, th.h)
	}
	th.h.mu.Lock()
	defer th.h.mu.Unlock()
	if d := th.h.d; len(d.Users)+len(d.Parties)+len(d.Orgs)+len(d.Beacons)+len(d.LFG) != 0 || d.Admin != "" {
		t.Errorf("things are left after everyone deleted their account: %d players, %d parties, %d orgs, %d beacons, %d group posts, admin %q",
			len(d.Users), len(d.Parties), len(d.Orgs), len(d.Beacons), len(d.LFG), d.Admin)
	}
}

// ---- every piece of text has a limit ----------------------------------------------

func TestHubCleanText(t *testing.T) {
	for _, c := range []struct {
		in   string
		max  int
		want string
	}{
		{"  hello   world  ", 40, "hello world"},
		{"tab\tand\nnew line", 40, "tab and new line"},
		{"bell\x07 and nothing\x00", 40, "bell and nothing"},
		{"zero\u200bwidth and soft\u00adhyphen", 40, "zerowidth and softhyphen"},
		{"turned \u202eround\u202c and \u2066kept apart\u2069", 60, "turned round and kept apart"},
		{"\ufeffmarked", 40, "marked"},
		{"private \ue000 use", 40, "private use"},
		{"broken \xff\xfe bytes", 40, "broken bytes"},
		{"line\u2028and\u2029paragraph", 40, "line and paragraph"},
		{"wide\u00a0and\u3000thin\u2009spaces", 40, "wide and thin spaces"},
		{"Zoë 🚀 Ωmega", 40, "Zoë 🚀 Ωmega"},
		{strings.Repeat("é", 50), 40, strings.Repeat("é", 40)},
		{strings.Repeat("€", 1000), 5, "€€€€€"},
		{strings.Repeat("x", 4<<20), 40, strings.Repeat("x", 40)},
		{"abcd efgh", 5, "abcd"},
		{"", 10, ""},
		{" \t\r\n ", 10, ""},
	} {
		if got := cleanText(c.in, c.max); got != c.want {
			t.Errorf("cleanText(%.40q, %d) = %q, want %q", c.in, c.max, got, c.want)
		}
	}
	for _, c := range []struct {
		in   string
		max  int
		want string
	}{
		{"one\r\ntwo\rthree\n\n\n\nfour\n\n", 100, "one\ntwo\nthree\n\nfour"},
		{"\n\n  lead\ttab  ", 100, "lead tab"},
		{"a\u202e\nb\x00", 100, "a\nb"},
		{strings.Repeat("ab\n", 10), 4, "ab\na"},
		{"", 10, ""},
	} {
		if got := cleanBlock(c.in, c.max); got != c.want {
			t.Errorf("cleanBlock(%.40q, %d) = %q, want %q", c.in, c.max, got, c.want)
		}
	}
	if n := strings.Count(cleanBlock(strings.Repeat("x\n", 500), 5000), "\n"); n != 199 {
		t.Errorf("a long text keeps %d lines, want 200", n+1)
	}
}

func longestRun(s string, r rune) int {
	best, run := 0, 0
	for _, c := range s {
		if c == r {
			run++
			if run > best {
				best = run
			}
		} else {
			run = 0
		}
	}
	return best
}

// Every text a player can type is cut to its limit, counted in characters.
// Each field gets its own letter, far too many times; what reaches the
// screen must be exactly as long as the limit.
func TestHubTextLimitsInOperations(t *testing.T) {
	th := newHubT(t)
	ada, _, _ := th.h.Register("Ada", "", true)
	ben, cid := th.user("Ben"), th.user("Cid")
	next := 'А' - 1 // Cyrillic: two bytes a letter, so a limit counted in bytes would show
	want := map[rune]int{}
	long := func(max int) string {
		next++
		want[next] = max
		return strings.Repeat(string(next), max+50)
	}
	th.ok(ada, "me.set", obj{"display": long(40), "activity": long(60), "place": long(60), "ship": long(40), "bio": long(300)})
	th.ok(ada, "me.ships", obj{"ships": []string{long(40)}})
	th.ok(ada, "admin.set", obj{"name": long(40), "motd": long(200)})
	th.ok(ada, "party.create", obj{"name": long(40)})
	th.ok(ada, "party.set", obj{"objective": long(200), "rally": long(60), "voice": long(80)})
	th.ok(ada, "party.me", obj{"role": long(24), "squad": long(24), "note": long(120)})
	th.ok(ada, "party.say", obj{"text": long(300)})
	th.ok(ada, "beacon.post", obj{"kind": "medical", "place": long(60), "note": long(200), "scope": "hub"})
	post := th.ok(ada, "lfg.post", obj{"activity": "mining", "title": long(60), "note": long(300), "place": long(60), "slots": 2, "scope": "hub"})
	th.ok(ben, "lfg.ask", obj{"id": str(post, "id"), "note": long(200)})
	og := str(th.ok(ada, "org.create", obj{"name": long(40), "tag": "TXT", "about": long(1000)}), "orgId")
	th.ok(ada, "org.set", obj{"orgId": og, "motd": long(200), "recruiting": "apply"})
	th.ok(ada, "org.member", obj{"orgId": og, "roles": []string{long(24)}, "note": long(120)})
	th.ok(ada, "org.post", obj{"orgId": og, "title": long(80), "text": long(2000)})
	th.ok(ada, "org.op", obj{"orgId": og, "op": obj{"title": long(80), "kind": long(24), "place": long(60), "brief": long(1500),
		"start": th.ms() + 3600_000, "minutes": 60, "slots": []obj{{"role": long(24), "count": 1}}}})
	th.ok(ada, "org.ledger", obj{"orgId": og, "entry": obj{"kind": "in", "amount": 5, "what": long(80), "who": long(40)}})
	th.ok(ben, "org.apply", obj{"orgId": og, "note": long(300)})
	th.ok(ada, "org.ban", obj{"orgId": og, "userId": cid, "on": true, "reason": long(120)})
	other := str(th.ok(ben, "org.create", obj{"name": "Other org", "tag": "OTH"}), "orgId")
	th.ok(ada, "org.stance", obj{"orgId": og, "otherId": other, "stance": "ally", "note": long(200)})
	ranks := ranksOf(th, ada, og)
	ranks[len(ranks)-1]["name"] = long(24)
	th.ok(ada, "org.ranks", obj{"orgId": og, "ranks": ranks})

	b, err := json.Marshal(th.view(ada))
	if err != nil {
		t.Fatal(err)
	}
	for r, max := range want {
		if got := longestRun(string(b), r); got != max {
			t.Errorf("the text written with %q: %d characters reach the screen, want %d", r, got, max)
		}
	}
	checkHub(t, th.h)
}

func TestHubStrictArguments(t *testing.T) {
	th := newHubT(t)
	ada := th.user("Ada")
	before := th.dump()
	for _, raw := range []string{
		`{"displayy":"x"}`, `{"display":7}`, `{"display":"a","extra":null}`, `[1]`, `"text"`, `7`,
		`{"display":"a"} {"display":"b"}`, `{"display":"a"}]`, `{`, `nul`, `{"display":"a",}`,
	} {
		_, e := th.h.Do(ada, "me.set", json.RawMessage(raw))
		if e == nil || e.Code != "bad-request" || e.Msg != "The request was not understood." {
			t.Errorf("me.set %s: %v, want it refused as not understood", raw, e)
		}
	}
	if th.dump() != before {
		t.Error("a request that was not understood changed something")
	}
	// No arguments at all is fine where none are needed.
	for _, raw := range []string{"", "null", "{}", " {} "} {
		if _, e := th.h.Do(ada, "notice.clear", json.RawMessage(raw)); e != nil {
			t.Errorf("notice.clear with %q: %s", raw, e.Msg)
		}
	}
	// An operation this hub does not have: the answer names it, tidied up.
	if msg := th.no(ada, "me.fly", nil, "bad-request"); !strings.Contains(msg, "me.fly") {
		t.Errorf("the answer does not name the unknown operation: %s", msg)
	}
	if msg := th.no(ada, "x\u202ey\n"+strings.Repeat("z", 500), nil, "bad-request"); strings.Contains(msg, "\u202e") || utf8.RuneCountInString(msg) > 150 {
		t.Errorf("an odd operation name comes back as it was sent: %q", msg)
	}
	// An account the hub does not have.
	if _, e := th.h.Do("unope", "me.set", nil); e == nil || e.Code != "auth" {
		t.Errorf("an unknown account: %v, want code auth", e)
	}
}

// ---- limits on how fast ------------------------------------------------------------

func TestHubRateLimiter(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	l := newRateLimiter(3, 10*time.Second)
	l.now = func() time.Time { return now }
	take := func(key string, want bool) time.Duration {
		t.Helper()
		ok, wait := l.take(key)
		if ok != want {
			t.Fatalf("take(%q) = %v, want %v", key, ok, want)
		}
		return wait
	}
	for i := 0; i < 3; i++ {
		take("a", true)
	}
	if wait := take("a", false); wait < 9900*time.Millisecond || wait > 10100*time.Millisecond {
		t.Errorf("an empty bucket says to wait %v, want 10s", wait)
	}
	take("b", true) // somebody else is not held up
	now = now.Add(4 * time.Second)
	if wait := take("a", false); wait < 5900*time.Millisecond || wait > 6100*time.Millisecond {
		t.Errorf("four seconds later the wait is %v, want 6s", wait)
	}
	now = now.Add(7 * time.Second)
	take("a", true)
	take("a", false)
	now = now.Add(time.Hour) // a long rest fills the bucket, but not beyond its size
	for i := 0; i < 3; i++ {
		take("a", true)
	}
	take("a", false)
	l.give("a") // a request that did not count gets its token back
	take("a", true)
	take("a", false)
	now = now.Add(time.Hour)
	for i := 0; i < 5; i++ {
		l.give("a") // never more than the bucket holds
	}
	l.give("nobody")
	for i := 0; i < 3; i++ {
		take("a", true)
	}
	take("a", false)

	for d, want := range map[time.Duration]int{-5 * time.Second: 1, 0: 1, 999 * time.Millisecond: 1, time.Second: 2, 59*time.Second + 1: 60} {
		if got := waitSecs(d); got != want {
			t.Errorf("waitSecs(%v) = %d, want %d", d, got, want)
		}
	}
}

func TestHubRateLimiterForgets(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	l := newRateLimiter(2, time.Second)
	l.now = func() time.Time { return now }
	for i := 0; i < maxLimiterKeys; i++ {
		l.take(fmt.Sprint("quiet", i))
	}
	if len(l.m) != maxLimiterKeys {
		t.Fatalf("%d keys remembered, want %d", len(l.m), maxLimiterKeys)
	}
	now = now.Add(time.Minute) // all of them have long been quiet
	l.take("fresh")
	if len(l.m) != 1 {
		t.Errorf("%d keys remembered after the quiet ones were dropped, want 1", len(l.m))
	}
	for i := 1; i < maxLimiterKeys; i++ {
		l.take(fmt.Sprint("busy", i))
	}
	l.take("one too many") // nobody is quiet: start over rather than grow without end
	if len(l.m) > maxLimiterKeys/2 {
		t.Errorf("%d keys remembered, the limiter keeps growing", len(l.m))
	}
}

func TestHubOperationLimit(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	lim := newRateLimiter(40, 500*time.Millisecond)
	lim.now = th.clock
	th.h.opLimit = lim
	try := func(uid, op string, args any) *hubErr {
		_, e := th.h.Do(uid, op, j(args))
		return e
	}
	for i := 0; i < 40; i++ {
		if e := try(ada, "notice.clear", nil); e != nil {
			t.Fatalf("tap %d: %s", i+1, e.Msg)
		}
	}
	before := th.dump()
	for _, op := range []string{"notice.clear", "user.find", "me.fly"} {
		e := try(ada, op, obj{"q": "be"})
		if op == "me.fly" { // an operation the hub does not have costs nothing
			if e == nil || e.Code != "bad-request" {
				t.Errorf("%s: %v", op, e)
			}
			continue
		}
		if e == nil || e.Code != "rate" || e.Wait != 1 {
			t.Fatalf("%s after 40 taps at once: %+v, want code rate and a wait of 1", op, e)
		}
		plainSentence(t, e.Msg)
	}
	if th.dump() != before {
		t.Error("a tap that was held back changed something")
	}
	if e := try(ben, "notice.clear", nil); e != nil {
		t.Errorf("Ben is held up by Ada's taps: %s", e.Msg)
	}
	th.step(time.Second) // two a second after the burst
	for i, want := range []bool{true, true, false} {
		if e := try(ada, "notice.clear", nil); (e == nil) != want {
			t.Errorf("tap %d a second later: %v", i+1, e)
		}
	}
}

// ---- what a helper is sent ----------------------------------------------------------

func TestHubPollState(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	first := th.poll(ada, nil)
	names := sortedKeys(first.Parts)
	eq(t, "parts of a new player", names, []string{"beacons", "blocked", "friends", "hub", "lfg", "me", "notices", "orgInvites", "party", "partyInvites", "requests"})
	eq(t, "parts with a hash", sortedKeys(first.Hashes), names)
	if first.Gone == nil || len(first.Gone) != 0 {
		t.Errorf("gone = %#v, want an empty list", first.Gone)
	}
	for name, raw := range first.Parts {
		if !json.Valid(raw) || len(first.Hashes[name]) != 16 {
			t.Errorf("part %s: %s with hash %q", name, raw, first.Hashes[name])
		}
	}
	// Nothing changed: nothing is sent again.
	again := th.poll(ada, first.Hashes)
	if len(again.Parts) != 0 || again.Rev != first.Rev || !reflect.DeepEqual(again.Hashes, first.Hashes) {
		t.Errorf("asked again with nothing changed: %d parts, rev %d after %d", len(again.Parts), again.Rev, first.Rev)
	}
	// One thing changed: only the parts it touches come back.
	th.ok(ben, "friend.add", obj{"id": ada})
	third := th.poll(ada, first.Hashes)
	eq(t, "parts after a friend request", sortedKeys(third.Parts), []string{"notices", "requests"})
	if third.Rev <= first.Rev {
		t.Errorf("rev %d after a change, was %d", third.Rev, first.Rev)
	}
	// A part that is no longer there is named, so the helper can drop it.
	og := str(th.ok(ada, "org.create", obj{"name": "Friday Mining Co", "tag": "FMC"}), "orgId")
	withOrg := th.poll(ada, third.Hashes)
	if _, ok := withOrg.Parts["org:"+og]; !ok {
		t.Errorf("no part for the new org: %v", sortedKeys(withOrg.Parts))
	}
	th.ok(ada, "org.disband", obj{"orgId": og, "confirmTag": "FMC"})
	eq(t, "gone after the org was disbanded", th.poll(ada, withOrg.Hashes).Gone, []string{"org:" + og})
	odd := th.poll(ada, map[string]string{"nope": "x"})
	eq(t, "gone for a part the hub never had", odd.Gone, []string{"nope"})
	if len(odd.Parts) != len(names) {
		t.Errorf("%d parts for a helper that has none of them, want %d", len(odd.Parts), len(names))
	}
	if _, e := th.h.pollState(context.Background(), "unope", nil, 0); e == nil || e.Code != "auth" {
		t.Errorf("state of an unknown account: %v", e)
	}
	// Only what the player may see is in there: nothing of Ben's own.
	if raw, _ := json.Marshal(first.Parts); strings.Contains(string(raw), ben) {
		t.Errorf("Ada's first state mentions Ben, whom she has nothing to do with")
	}
}

func TestHubLongPoll(t *testing.T) {
	t.Parallel()
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	first := th.poll(ada, nil)
	bg := context.Background()

	// Nothing happens: the question is held, and answered empty when its time is up.
	start := time.Now()
	ans, e := th.h.pollState(bg, ada, first.Hashes, 200*time.Millisecond)
	if e != nil || len(ans.Parts) != 0 || time.Since(start) < 190*time.Millisecond {
		t.Errorf("a held question came back after %v with %d parts (%v)", time.Since(start), len(ans.Parts), e)
	}

	// Something happens: the answer comes at once, with what changed.
	got := make(chan hubStateAnswer, 1)
	go func() {
		ans, _ := th.h.pollState(bg, ada, first.Hashes, hubPollMax)
		got <- ans
	}()
	waitFor(t, "the question to be held", 10*time.Second, func() bool { return th.held(ada) == 1 })
	th.ok(ben, "me.set", obj{"activity": "Mining"}) // nothing Ada can see
	select {
	case <-got:
		t.Fatal("the question was answered although nothing changed for Ada")
	case <-time.After(50 * time.Millisecond):
	}
	th.ok(ben, "friend.add", obj{"id": ada})
	select {
	case ans := <-got:
		if _, ok := ans.Parts["requests"]; !ok {
			t.Errorf("woken with %v, want the friend request", sortedKeys(ans.Parts))
		}
	case <-time.After(10 * time.Second):
		t.Fatal("a change did not wake the held question")
	}

	// The helper hangs up: the hub lets go as well.
	now := th.poll(ada, nil)
	ctx, hangUp := context.WithCancel(bg)
	done := make(chan struct{})
	go func() {
		th.h.pollState(ctx, ada, now.Hashes, hubPollMax)
		close(done)
	}()
	waitFor(t, "the question to be held", 10*time.Second, func() bool { return th.held(ada) == 1 })
	hangUp()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("hanging up did not end the held question")
	}
	th.h.mu.Lock()
	defer th.h.mu.Unlock()
	if len(th.h.polls) != 0 || th.h.totalPolls != 0 {
		t.Errorf("questions still counted as open: %v, %d in all", th.h.polls, th.h.totalPolls)
	}
}

func TestHubPollLimits(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	first := th.poll(ada, nil)
	bg := context.Background()
	refused := func(what string, e *hubErr, wait int) {
		t.Helper()
		if e == nil || e.Code != "rate" || e.Wait != wait {
			t.Fatalf("%s: %+v, want code rate and a wait of %d", what, e, wait)
		}
		plainSentence(t, e.Msg)
	}

	// Three questions held at once is the most for one account.
	ctx, hangUp := context.WithCancel(bg)
	var wg sync.WaitGroup
	for i := 0; i < maxPollsPerUser; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			th.h.pollState(ctx, ada, first.Hashes, hubPollMax)
		}()
	}
	waitFor(t, "three questions to be held", 10*time.Second, func() bool { return th.held(ada) == maxPollsPerUser })
	_, e := th.h.pollState(bg, ada, nil, 0)
	refused("a fourth question", e, 5)
	th.poll(ben, nil) // somebody else is not held up
	hangUp()
	wg.Wait()
	th.poll(ada, nil)

	// And all in all the hub holds only so many.
	th.h.mu.Lock()
	th.h.totalPolls = maxPollsTotal
	th.h.mu.Unlock()
	_, e = th.h.pollState(bg, ben, nil, 0)
	refused("a question to a hub that holds as many as it can", e, 5)
	th.h.mu.Lock()
	th.h.totalPolls = 0
	th.h.mu.Unlock()

	// Asking over and over: sixty at once, then ten a second.
	lim := newRateLimiter(60, 100*time.Millisecond)
	lim.now = th.clock
	th.h.pollLimit = lim
	for i := 0; i < 60; i++ {
		th.poll(ada, nil)
	}
	_, e = th.h.pollState(bg, ada, nil, 0)
	refused("the 61st question at once", e, 1)
	th.poll(ben, nil)
	th.step(time.Second)
	for i := 0; i < 10; i++ {
		th.poll(ada, nil)
	}
	_, e = th.h.pollState(bg, ada, nil, 0)
	refused("the 11th question a second later", e, 1)
	if th.held(ada) != 0 {
		t.Errorf("%d questions counted as open after all were answered", th.held(ada))
	}
}

func TestHubPresence(t *testing.T) {
	th := newHubT(t)
	ada, ben := th.user("Ada"), th.user("Ben")
	th.befriend(ada, ben)
	look := func(what string, online bool, status string, seen int64) {
		t.Helper()
		v := th.view(ben)
		f := byID(list(v, "friends"), ada)
		count := 0.0
		if online {
			count = 1
		}
		if yes(f, "online") != online || str(f, "status") != status || int64(num(f, "seen")) != seen || num(v, "hub", "online") != count {
			t.Errorf("%s: Ben sees online=%v status=%q seen=%v and %v online on the hub; want %v, %q, %d, %v",
				what, f["online"], f["status"], f["seen"], at(v, "hub", "online"), online, status, seen, count)
		}
	}
	look("before her helper asked for anything", false, "offline", 0)
	th.poll(ada, nil)
	last := th.ms()
	look("after her helper asked", true, "online", 0)
	th.pass(44 * time.Second)
	look("44 seconds later", true, "online", 0)
	rev := th.h.rev
	th.pass(2 * time.Second)
	look("46 seconds later", false, "offline", last)
	if th.h.rev == rev {
		t.Error("going offline did not tell anyone")
	}
	th.ok(ada, "me.set", obj{"status": "away"})
	look("a new status set while away", false, "offline", last)
	th.poll(ada, nil)
	look("back, and away", true, "away", 0)
	// Hidden: offline to everyone else, and not counted.
	th.ok(ada, "me.set", obj{"status": "hidden"})
	th.poll(ada, nil)
	look("hidden", false, "offline", 0)
	if got := str(th.view(ada), "me", "status"); got != "hidden" {
		t.Errorf("Ada sees her own status as %q", got)
	}
}

// ---- the hub file ---------------------------------------------------------------------

func TestHubOutOfSpace(t *testing.T) {
	th := openHubT(t, filepath.Join(t.TempDir(), "hub.json"))
	h := th.h
	h.mu.Lock()
	h.fileCap = 4000
	h.mu.Unlock()
	ada, _, _ := h.Register("Ada", "", true)
	ben := th.user("Ben")
	th.befriend(ada, ben)
	th.ok(ada, "party.create", obj{"name": "Dig night"})
	for i := 0; i < 20; i++ {
		th.ok(ada, "party.say", obj{"text": strings.Repeat("x", 300)})
	}
	bid := str(th.ok(ben, "beacon.post", obj{"kind": "medical", "place": "Daymar", "note": "In the bunker", "scope": "friends"}), "id")
	h.saveNow()

	// Nothing new fits ...
	const full = "This hub is out of space. Ask the person who runs it to clear out old things."
	for _, c := range []struct {
		uid, op string
		args    obj
	}{
		{ada, "party.say", obj{"text": "One more"}},
		{ben, "me.set", obj{"display": "Ben"}},
		{ben, "party.create", obj{"name": "Mine"}},
		{ben, "org.create", obj{"name": "Friday Mining Co", "tag": "FMC"}},
		{ada, "beacon.respond", obj{"id": bid, "state": "coming"}},
	} {
		if msg := th.no(c.uid, c.op, c.args, "limit"); msg != full {
			t.Errorf("%s on a full hub: %s", c.op, msg)
		}
	}
	if _, _, e := h.Register("Cid", testCode, false); e == nil || e.Code != "limit" {
		t.Errorf("a new account on a full hub: %v", e)
	}
	// ... but everyone can still look, and take things away.
	th.ok(ben, "user.find", obj{"q": "ad"})
	th.poll(ben, nil)
	th.ok(ben, "beacon.close", obj{"id": bid})
	th.ok(ben, "notice.clear", nil)
	th.ok(ada, "admin.set", obj{"motd": "Tidying up"})
	th.ok(ada, "party.leave", nil) // the party goes with its last member, and its chat with it
	th.no(ada, "me.set", obj{"display": "Ada"}, "limit")
	h.saveNow() // the next save shows that there is room again
	th.ok(ada, "me.set", obj{"display": "Ada"})
	if _, _, e := h.Register("Cid", testCode, false); e != nil {
		t.Errorf("a new account after room was made: %s", e.Msg)
	}
	checkHub(t, h)
}

func TestHubSaveAndLoad(t *testing.T) {
	path := filepath.Join(t.TempDir(), "hub", "hub.json")
	th := openHubT(t, path)
	ids := fillHub(th)
	zed, secret, e := th.h.Register("Zed", testCode, false)
	if e != nil {
		t.Fatal(e.Msg)
	}
	ids = append(ids, zed)
	th.poll(ids[0], nil)
	th.pass(time.Minute) // Ada was around, and is gone again
	checkHub(t, th.h)
	views := map[string]map[string]any{}
	for _, id := range ids {
		views[id] = th.view(id)
	}
	at := th.clock()
	th.h.Close()
	want := th.dump()

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("the hub was not saved: %v", err)
	}
	if strings.Contains(string(raw), secret) || !strings.Contains(string(raw), hashSecret(secret)) {
		t.Error("the file should hold the hash of an account key, never the key")
	}
	if fi, err := os.Stat(path); err != nil || (runtime.GOOS != "windows" && fi.Mode().Perm() != 0o600) {
		t.Errorf("the file should be for its owner alone: %v %v", fi.Mode(), err)
	}
	if entries, _ := os.ReadDir(filepath.Dir(path)); len(entries) != 1 {
		t.Errorf("%d files in the hub's folder, want just hub.json", len(entries))
	}
	// A closed hub writes nothing more.
	th.ok(ids[0], "me.set", obj{"display": "Later"})
	th.h.saveNow()
	if now, _ := os.ReadFile(path); !bytes.Equal(now, raw) {
		t.Error("the file changed after the hub was closed")
	}

	th2 := openHubT(t, path)
	th2.mu.Lock()
	th2.now = at
	th2.mu.Unlock()
	if got := th2.dump(); got != want {
		t.Errorf("the hub read back differs from the one saved%s", firstDifference(want, got))
	}
	checkHub(t, th2.h)
	for _, id := range ids {
		eq(t, "what "+id+" is shown after loading", th2.view(id), views[id])
	}
	if th2.h.auth(zed+"."+secret) != zed {
		t.Error("an account key no longer works after loading")
	}
	for _, key := range []string{zed + ".wrong", zed, "", ".", "nobody." + secret, zed + "." + secret + "x", "." + secret} {
		if got := th2.h.auth(key); got != "" {
			t.Errorf("the key %q is taken for %s", key, got)
		}
	}
	if _, _, e := th2.h.Register("ZED", testCode, false); e == nil || e.Code != "conflict" {
		t.Errorf("a taken handle after loading: %v", e)
	}
	// Saving again changes nothing.
	th2.h.Close()
	if now, _ := os.ReadFile(path); !bytes.Equal(now, raw) {
		t.Error("loading and saving again changed the file")
	}
}

func firstDifference(want, got string) string {
	i := 0
	for i < len(want) && i < len(got) && want[i] == got[i] {
		i++
	}
	from := i - 150
	if from < 0 {
		from = 0
	}
	cut := func(s string) string {
		to := i + 150
		if to > len(s) {
			to = len(s)
		}
		if from > len(s) {
			return ""
		}
		return s[from:to]
	}
	return fmt.Sprintf(" (at byte %d)\n  want …%s…\n  got  …%s…", i, cut(want), cut(got))
}

func TestHubDamagedFiles(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) string {
		path := filepath.Join(dir, name, "hub.json")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	// Not readable as a hub at all: kept aside for the owner, and a fresh hub starts.
	for i, content := range []string{
		`{"v":1,"name":"Cut short","users":{"u1":{"id":"u1","handle":"Ada","key":"`,
		``,
		`hello`,
		`{"v":1,"users":["a list where a table belongs"]}`,
		`{"v":1,"users":{"u1":{"handle":5}}}`,
		`[1,2,3]`,
		"\x00\x00\x00\x00",
	} {
		path := write(fmt.Sprint("broken", i), content)
		h, err := openHubService(path)
		if err != nil {
			t.Errorf("file %d: %v", i, err)
			continue
		}
		if kept, err := os.ReadFile(path + ".broken"); err != nil || string(kept) != content {
			t.Errorf("file %d: the unreadable file was not kept aside (%v)", i, err)
		}
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Errorf("file %d: the unreadable file is still in place", i)
		}
		th := hubTOn(t, h)
		ada := th.user("Ada")
		th.ok(ada, "me.set", obj{"display": "Ada L."})
		checkHub(t, h)
		h.Close()
		again, err := openHubService(path)
		if err != nil || len(again.d.Users) != 1 {
			t.Errorf("file %d: the fresh hub was not saved in its place (%v)", i, err)
		}
		if again != nil {
			again.Close()
		}
	}
	// Readable, but empty in odd ways: the hub starts as if new.
	for i, content := range []string{
		`null`, `{}`, `{"users":null,"parties":null,"orgs":null,"beacons":null,"lfg":null}`,
		`{"v":7,"name":"","registration":"","code":"","users":{},"parties":{},"orgs":{}}`,
	} {
		path := write(fmt.Sprint("empty", i), content)
		h, err := openHubService(path)
		if err != nil {
			t.Errorf("empty file %d: %v", i, err)
			continue
		}
		if _, err := os.Stat(path + ".broken"); err == nil {
			t.Errorf("empty file %d was put aside as unreadable", i)
		}
		th := hubTOn(t, h)
		ada := th.user("Ada")
		th.ok(ada, "party.create", obj{"name": "Dig night"})
		th.ok(ada, "org.create", obj{"name": "Friday Mining Co", "tag": "FMC"})
		th.ok(ada, "beacon.post", obj{"kind": "medical", "place": "Daymar", "note": "In the bunker", "scope": "hub"})
		th.pass(time.Minute)
		checkHub(t, h)
		h.Close()
	}
	// A folder where the file should be: the caller is told.
	if err := os.MkdirAll(filepath.Join(dir, "folder", "hub.json"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := openHubService(filepath.Join(dir, "folder", "hub.json")); err == nil {
		t.Error("a folder in place of the file was read without complaint")
	}
}

// A file that reads fine but does not fit together: names that lead nowhere,
// empty places, people in two parties at once. Loading repairs it.
const oddHubFile = `{
 "v": 1, "name": "  Odd \u202e hub  ", "motd": "x", "registration": "maybe", "code": "abcd1234", "admin": "ughost",
 "users": {
  "u1": {"id": "u1", "handle": "Ada", "key": "k1", "created": 1, "status": "sleepy",
         "friends": {"u2": 5, "ughost": 5, "u1": 5, "u3": 0},
         "reqOut": {"u3": 7, "ughost": 1, "u2": 4}, "reqIn": {"u5": 3},
         "blocked": {"ughost": 1, "u1": 2},
         "party": "pnone", "partyInv": {"pnone": {"from": "u2", "at": 1}, "p1": {"from": "ughost", "at": 1}},
         "orgs": ["o1", "onone", "o1"], "orgInv": {"onone": {"from": "u2", "at": 1}}},
  "u2": {"id": "wrong-id", "handle": "ada", "key": "k2", "created": 2, "party": "p1"},
  "u3": {"id": "u3", "handle": "no spaces allowed", "key": "k3", "party": "p1", "orgs": ["o2"]},
  "u4": null,
  "u5": {"id": "u5", "handle": "Eve", "key": "k5", "party": "p2", "orgs": ["o1", "o2", "o4", "o5", "o6"]}
 },
 "parties": {
  "p1": {"id": "p1", "name": "Crew", "code": "", "leader": "ughost",
         "members": [null, {"id": "u2", "joined": 1}, {"id": "ughost", "joined": 1}, {"id": "u2", "joined": 2}, {"id": "u3", "joined": 3}],
         "invited": {"u1": {"from": "u2", "at": 1}, "ughost": {"from": "u2", "at": 1}, "u3": {"from": "u2", "at": 1}},
         "ready": {"by": "u2", "at": 1, "until": 2, "answers": {"ughost": true, "u2": true}}},
  "p2": {"id": "p2", "name": "Empty", "members": []},
  "p3": null,
  "p4": {"id": "p4", "name": "Other", "leader": "u5", "members": [{"id": "u2", "joined": 1}]}
 },
 "beacons": [null,
  {"id": "b2", "by": "u1", "kind": "medical", "scope": "friends", "at": 1, "until": 99999999999999}],
 "lfg": [null,
  {"id": "l1", "by": "u1", "activity": "mining", "title": "T", "slots": 2, "scope": "friends", "at": 1, "until": 99999999999999, "asks": {"ughost": null, "u2": null, "u5": {"at": 1}}}],
 "orgs": {
  "o1": {"id": "o1", "name": "One", "tag": "ONE", "recruiting": "open", "color": "#112233", "owner": "ughost",
         "ranks": [{"id": "r1", "name": "Boss", "level": 100}, {"id": "r2", "name": "Hand", "level": 1}], "rankSeq": 2,
         "members": {"u1": {"id": "u1", "rank": "rnone", "joined": 1}, "ughost": {"id": "ughost", "rank": "r1", "joined": 1}, "u2": null},
         "applied": {"u1": {"at": 1}, "ughost": {"at": 1}, "u5": null},
         "invited": {"u5": {"from": "u1", "at": 1}, "ughost": {"from": "u1", "at": 1}},
         "bans": {"u5": null},
         "posts": [null, {"id": "n1", "by": "u1", "title": "Hi", "at": 1}],
         "ops": [null, {"id": "e1", "by": "u1", "title": "Op", "start": 99999999999999, "minutes": 60, "rsvp": {"ughost": {"answer": "yes", "at": 1}, "u1": null}}],
         "stances": {"onone": {"stance": "ally", "by": "u1", "at": 1}, "o1": {"stance": "ally", "by": "u1", "at": 1}, "o2": null},
         "ledger": [null, {"id": "g1", "kind": "in", "amount": 5, "by": "u1", "at": 1}]},
  "o2": {"id": "o2", "name": "Two", "tag": "TWO", "owner": "u3", "ranks": [{"id": "r1", "name": "A", "level": 5}, {"id": "r1", "name": "B", "level": 5}], "members": {}},
  "o3": null,
  "o4": {"id": "o4", "name": "Nobody", "tag": "NOB", "owner": "u9", "ranks": [], "members": {}},
  "o5": {"id": "o5", "name": "Five", "tag": "FIVE", "color": "#abcdef", "recruiting": "open", "owner": "u5",
         "ranks": [{"id": "r1", "name": "Boss", "level": 100}, {"id": "r2", "name": "Hand", "level": 1}],
         "members": {"u5": {"id": "u5", "rank": "r2", "joined": 1}}},
  "o6": {"id": "o6", "name": "Six", "tag": "SIX", "color": "#abcdef", "recruiting": "open", "owner": "u5",
         "ranks": [{"id": "r1", "name": "Boss", "level": 100}, {"id": "r2", "name": "Hand", "level": 1}],
         "members": {"u5": {"id": "u5", "rank": "r1", "joined": 1}, "u1": {"id": "u1", "rank": "r1", "joined": 2}}}
 }
}`

func TestHubFileThatDoesNotFitTogether(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "hub.json")
	if !json.Valid([]byte(oddHubFile)) {
		t.Fatal("the test's own file is not JSON")
	}
	if err := os.WriteFile(path, []byte(oddHubFile), 0o600); err != nil {
		t.Fatal(err)
	}
	th := openHubT(t, path)
	h := th.h
	if _, err := os.Stat(path + ".broken"); err == nil {
		t.Error("a file that reads fine was put aside")
	}
	checkHub(t, h)
	h.mu.Lock()
	d := &h.d
	if d.Name != "Odd hub" || d.Admin != "" || d.Code != "ABCD1234" {
		t.Errorf("name %q, admin %q, code %q", d.Name, d.Admin, d.Code)
	}
	if len(d.Users) != 4 || d.Users["u1"].Handle != "Ada" || !strings.HasPrefix(d.Users["u2"].Handle, "Player_") || !strings.HasPrefix(d.Users["u3"].Handle, "Player_") {
		t.Errorf("players after loading: %d", len(d.Users))
	}
	if o := d.Orgs["o1"]; o == nil || o.Owner != "u1" || o.Members["u1"].Rank != "r1" {
		t.Errorf("the org whose owner is gone did not go to its remaining member")
	}
	if d.Orgs["o4"] != nil || d.Parties["p2"] != nil || d.Parties["p3"] != nil || d.Parties["p4"] != nil {
		t.Error("an org or party without anyone in it was kept")
	}
	if p := d.Parties["p1"]; p == nil || len(p.Members) != 2 || !memberIn(p.Members, p.Leader) || p.Code == "" {
		t.Errorf("the party was not put right: %+v", p)
	}
	h.mu.Unlock()

	// It is steady: saved and read again, nothing changes any more.
	first := th.dump()
	second := filepath.Join(dir, "again.json")
	if err := os.WriteFile(second, []byte(first), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := openHubT(t, second).dump(); got != first {
		t.Errorf("reading the repaired hub again changes it once more%s", firstDifference(first, got))
	}
	// And it works: a new player joins with the code, everyone can act and leave.
	if _, _, e := h.Register("Newcomer", "abcd1234", false); e != nil {
		t.Errorf("joining the repaired hub: %s", e.Msg)
	}
	th.pass(time.Minute)
	h.mu.Lock()
	ids := sortedKeys(h.d.Users)
	h.mu.Unlock()
	for _, id := range ids {
		th.do(id, "me.set", obj{"status": "away"})
		th.do(id, "party.say", obj{"text": "Still here"})
		th.poll(id, nil)
	}
	checkHub(t, h)
	for _, id := range ids {
		th.ok(id, "me.delete", obj{"confirm": true})
		checkHub(t, h)
	}
}

// spoil changes a hub file the way careless hands might: values emptied,
// entries dropped or doubled, names swapped for other names, numbers off.
// Mostly the file still reads; when it does not, it is put aside like any
// other unreadable file and a fresh hub starts.
func spoil(v any, rng *rand.Rand, names []string, level int) any {
	luck := func() int { return rng.Intn(400 / level) }
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			switch n := luck(); {
			case n < 3:
			case n < 6:
				out[k] = nil
			case n < 9:
				out[names[rng.Intn(len(names))]] = spoil(x[k], rng, names, level)
			default:
				out[k] = spoil(x[k], rng, names, level)
			}
		}
		return out
	case []any:
		out := []any{}
		for _, e := range x {
			switch n := luck(); {
			case n < 3:
			case n < 6:
				out = append(out, nil)
			case n < 9:
				out = append(out, spoil(e, rng, names, level), spoil(e, rng, names, level))
			default:
				out = append(out, spoil(e, rng, names, level))
			}
		}
		return out
	case string:
		if luck() < 8 {
			return names[rng.Intn(len(names))]
		}
	case float64:
		switch n := luck(); {
		case n < 3:
			return 0.0
		case n < 6:
			return -1.0
		case n < 8:
			return 1e15
		}
	}
	return v
}

func collectNames(v any, into map[string]bool) {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			into[k] = true
			collectNames(e, into)
		}
	case []any:
		for _, e := range x {
			collectNames(e, into)
		}
	case string:
		if len(x) <= 24 {
			into[x] = true
		}
	}
}

// viewTrouble builds what every player would be shown and lists what fails.
func viewTrouble(h *hubService) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	for _, id := range sortedKeys(h.d.Users) {
		u := h.d.Users[id]
		if u == nil {
			out = append(out, "player "+id+" is empty")
			continue
		}
		if _, err := json.Marshal(h.partsFor(u)); err != nil {
			out = append(out, fmt.Sprintf("what %s would be shown cannot be put together: %v", id, err))
		}
	}
	return out
}

// Whatever a spoilt file holds, loading it must leave a hub that players can
// use: nothing falls over, whatever they do, and what each of them would be
// shown can always be put together.
func TestHubSpoiltFiles(t *testing.T) {
	th := newHubT(t)
	fillHub(th)
	var good any
	if err := json.Unmarshal([]byte(th.dump()), &good); err != nil {
		t.Fatal(err)
	}
	set := map[string]bool{"": true, "nobody": true}
	collectNames(good, set)
	names := sortedKeys(set)
	dir := t.TempDir()
	path := filepath.Join(dir, "hub.json")
	rng := rand.New(rand.NewSource(20260101))
	failures, aside := 0, 0
	for round := 0; round < 400 && failures < 3; round++ {
		raw, err := json.Marshal(spoil(good, rng, names, 1+round%4))
		if err != nil {
			t.Fatal(err)
		}
		trouble := func() (trouble []string) {
			defer func() {
				if r := recover(); r != nil {
					trouble = append(trouble, fmt.Sprintf("it fell over: %v\n%s", r, debug.Stack()))
				}
			}()
			os.Remove(path + ".broken")
			if err := os.WriteFile(path, raw, 0o600); err != nil {
				t.Fatal(err)
			}
			h, err := openHubService(path)
			if err != nil {
				return []string{"it could not be opened: " + err.Error()}
			}
			if _, err := os.Stat(path + ".broken"); err == nil {
				aside++ // a name ended up where it cannot be read: a fresh hub starts instead
			}
			x := hubTOn(t, h)
			trouble = viewTrouble(h)
			h.tick()
			h.mu.Lock()
			ids, orgs := sortedKeys(h.d.Users), sortedKeys(h.d.Orgs)
			h.mu.Unlock()
			for _, id := range ids {
				x.do(id, "me.set", obj{"status": "away"})
				x.do(id, "party.say", obj{"text": "Still here"})
				x.do(id, "party.leave", nil)
				for _, o := range orgs {
					x.do(id, "org.rsvp", obj{"orgId": o, "opId": "none", "answer": "yes"})
					x.do(id, "org.leave", obj{"orgId": o})
				}
				x.h.pollState(context.Background(), id, nil, 0)
			}
			trouble = append(trouble, viewTrouble(h)...)
			for _, id := range ids {
				x.do(id, "me.delete", obj{"confirm": true})
			}
			return append(trouble, viewTrouble(h)...)
		}()
		if len(trouble) > 0 {
			failures++
			if len(trouble) > 6 {
				trouble = trouble[:6]
			}
			t.Errorf("spoilt file %d:\n  %s\nthe file: %.3000s", round, strings.Join(trouble, "\n  "), raw)
		}
	}
	if aside > 300 {
		t.Errorf("%d of 400 spoilt files were put aside as unreadable; the rest says too little", aside)
	}
}
