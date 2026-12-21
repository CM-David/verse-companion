package main

// The social hub: friends, parties, help beacons, the group finder and orgs.
//
// IMPORTANT RULE: nothing that comes from the game's telemetry may ever
// reach a hub. The hub code does not read Live, telemetry frames, the
// session or the game log, and it must stay that way. Everything stored
// here was typed or picked by the player on the tablet (their handle, their
// status line, the place they chose from a list, and so on).
//
// There is no central server. Every helper carries its own hub. A helper
// uses one of three hubs:
//
//	demo   - a made-up hub kept in memory (fictional people and orgs)
//	local  - the hub built into this helper, saved under data/hub/
//	remote - somebody else's hub, reached over the network (HubURL)
//
// A player can let friends reach the built-in hub ("hosting"); it is then
// served on its own port so the tablet API is never exposed. "-hub" runs
// only the hub, for a small server.
//
// Files:
//
//	hub.go       the service: data, saving, presence, small helpers
//	hub_ops.go   what players can do (profile, friends, party, beacons, groups)
//	hub_orgs.go  what players can do in orgs
//	hub_view.go  what each player gets to see
//	hub_http.go  the network face of a hub, with its limits
//	hub_link.go  this helper's connection to a hub and the tablet routes
//	hub_demo.go  the made-up hub for demo mode

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const hubAPI = 1 // version of the hub protocol

// Limits. They keep one hub small enough to live in memory and in one file.
const (
	maxHubUsers       = 5000
	maxFriends        = 200
	maxOpenRequests   = 50
	maxBlocked        = 200
	maxShips          = 60
	maxPartySize      = 40
	maxPartyInvites   = 20
	maxPartyChat      = 100
	maxBeaconsEach    = 3
	maxBeaconReplies  = 50
	maxLFGEach        = 2
	maxLFGAsks        = 50
	maxOrgsPerUser    = 3
	maxOrgs           = 500
	maxOrgMembers     = 500
	maxOrgPosts       = 100
	maxOrgOps         = 200
	maxOrgLedger      = 500
	maxOrgWaiting     = 100 // applications, and invites
	maxOrgBans        = 200
	maxOrgStances     = 100
	maxOrgRanks       = 12
	maxNotices        = 50
	maxInvitesEach    = 50       // open party invites, and open org invites, one player can hold
	maxBoardShown     = 200      // beacons, and group posts, one player is shown (the newest)
	maxHubFile        = 32 << 20 // bytes; a saved hub larger than this takes no new content
	maxLimiterKeys    = 20000    // addresses (or accounts) one rate limiter remembers
	maxPollsPerUser   = 3
	maxPollsTotal     = 2000
	hubPollMax        = 25 * time.Second
	hubOnlineFor      = 45 * time.Second
	hubReadyWindow    = 60 * time.Second
	hubReadyKeep      = 10 * time.Minute
	hubPartyIdle      = 12 * time.Hour
	hubOldOpKeep      = 30 * 24 * time.Hour
	hubSaveDelay      = 2 * time.Second
	hubJanitorEvery   = 3 * time.Second
	hubCodeAlphabet   = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // no I, O, 0, 1
	hubIDAlphabet     = "abcdefghijkmnpqrstuvwxyz23456789"
	hubDefaultName    = "Verse Companion hub"
	hubDefaultColor   = "#35d0c0"
	hubRegistrationOn = "open"
)

// hubErr is a refusal the player should read: a plain sentence plus a short
// code for programs.
type hubErr struct {
	Code string
	Msg  string
	Wait int // seconds, only with code "rate"
}

func (e *hubErr) Error() string { return e.Msg }

func errBad(msg string) *hubErr   { return &hubErr{Code: "bad-request", Msg: msg} }
func errNo(msg string) *hubErr    { return &hubErr{Code: "not-allowed", Msg: msg} }
func errGone(msg string) *hubErr  { return &hubErr{Code: "not-found", Msg: msg} }
func errLimit(msg string) *hubErr { return &hubErr{Code: "limit", Msg: msg} }
func errTaken(msg string) *hubErr { return &hubErr{Code: "conflict", Msg: msg} }

var errNoAccount = &hubErr{Code: "auth", Msg: "The hub does not know this account."}

// ---- stored data -----------------------------------------------------------

type hubData struct {
	V            int                  `json:"v"`
	Name         string               `json:"name"`
	Motd         string               `json:"motd,omitempty"`
	Registration string               `json:"registration"` // open | closed
	Code         string               `json:"code,omitempty"`
	Admin        string               `json:"admin,omitempty"` // user id
	Users        map[string]*hubUser  `json:"users"`
	Parties      map[string]*hubParty `json:"parties"`
	Beacons      []*hubBeacon         `json:"beacons"`
	LFG          []*hubLFG            `json:"lfg"`
	Orgs         map[string]*hubOrg   `json:"orgs"`
}

type hubInvite struct {
	From string `json:"from"`
	At   int64  `json:"at"`
}

type hubNotice struct {
	ID   int64             `json:"id"`
	At   int64             `json:"at"`
	Kind string            `json:"kind"`
	Text string            `json:"text"`
	Ref  map[string]string `json:"ref,omitempty"`
}

type hubUser struct {
	ID         string               `json:"id"`
	Handle     string               `json:"handle"`
	Key        string               `json:"key"` // SHA-256 of the account secret, never the secret
	Created    int64                `json:"created"`
	Seen       int64                `json:"seen,omitempty"`
	Display    string               `json:"display,omitempty"`
	Status     string               `json:"status,omitempty"` // online | busy | away | hidden
	Activity   string               `json:"activity,omitempty"`
	Place      string               `json:"place,omitempty"`
	Ship       string               `json:"ship,omitempty"`
	Bio        string               `json:"bio,omitempty"`
	Open       bool                 `json:"open,omitempty"`
	Ships      []string             `json:"ships,omitempty"`
	Friends    map[string]int64     `json:"friends,omitempty"`
	ReqIn      map[string]int64     `json:"reqIn,omitempty"`
	ReqOut     map[string]int64     `json:"reqOut,omitempty"`
	Blocked    map[string]int64     `json:"blocked,omitempty"`
	Party      string               `json:"party,omitempty"`
	PartyInv   map[string]hubInvite `json:"partyInv,omitempty"`
	Orgs       []string             `json:"orgs,omitempty"`
	OrgInv     map[string]hubInvite `json:"orgInv,omitempty"`
	Notices    []hubNotice          `json:"notices,omitempty"`
	NoticeSeq  int64                `json:"noticeSeq,omitempty"`
	NoticeRead int64                `json:"noticeRead,omitempty"`
	Bot        bool                 `json:"bot,omitempty"` // demo only
}

func (u *hubUser) fix() {
	if u.Friends == nil {
		u.Friends = map[string]int64{}
	}
	if u.ReqIn == nil {
		u.ReqIn = map[string]int64{}
	}
	if u.ReqOut == nil {
		u.ReqOut = map[string]int64{}
	}
	if u.Blocked == nil {
		u.Blocked = map[string]int64{}
	}
	if u.PartyInv == nil {
		u.PartyInv = map[string]hubInvite{}
	}
	if u.OrgInv == nil {
		u.OrgInv = map[string]hubInvite{}
	}
	if u.Status == "" {
		u.Status = "online"
	}
}

func (u *hubUser) inOrg(id string) bool {
	for _, o := range u.Orgs {
		if o == id {
			return true
		}
	}
	return false
}

type partyMember struct {
	ID     string `json:"id"`
	Role   string `json:"role,omitempty"`
	Squad  string `json:"squad,omitempty"`
	Note   string `json:"note,omitempty"`
	Joined int64  `json:"joined"`
}

type partyMsg struct {
	ID     int64  `json:"id"`
	From   string `json:"from"`   // "" for lines written by the hub itself
	Handle string `json:"handle"` // the sender's handle at the time
	Text   string `json:"text"`
	At     int64  `json:"at"`
	Kind   string `json:"kind"` // say | sys
}

type readyCheck struct {
	By      string          `json:"by"`
	At      int64           `json:"at"`
	Until   int64           `json:"until"`
	Answers map[string]bool `json:"answers"`
	Done    bool            `json:"done"`
}

type hubParty struct {
	ID        string               `json:"id"`
	Name      string               `json:"name"`
	Code      string               `json:"code"`
	Leader    string               `json:"leader"`
	Objective string               `json:"objective,omitempty"`
	Rally     string               `json:"rally,omitempty"`
	Voice     string               `json:"voice,omitempty"`
	Open      bool                 `json:"open,omitempty"`
	Created   int64                `json:"created"`
	Members   []*partyMember       `json:"members"`
	Invited   map[string]hubInvite `json:"invited,omitempty"`
	Chat      []partyMsg           `json:"chat,omitempty"`
	ChatSeq   int64                `json:"chatSeq,omitempty"`
	Ready     *readyCheck          `json:"ready,omitempty"`

	touched time.Time // last time a member was around; not saved
}

func (p *hubParty) member(id string) *partyMember {
	for _, m := range p.Members {
		if m.ID == id {
			return m
		}
	}
	return nil
}

type beaconReply struct {
	State string `json:"state"` // coming | cant
	At    int64  `json:"at"`
}

type hubBeacon struct {
	ID      string                 `json:"id"`
	By      string                 `json:"by"`
	Kind    string                 `json:"kind"`
	Place   string                 `json:"place,omitempty"`
	Note    string                 `json:"note,omitempty"`
	Scope   string                 `json:"scope"`
	At      int64                  `json:"at"`
	Until   int64                  `json:"until"`
	Replies map[string]beaconReply `json:"replies,omitempty"`
}

type lfgAsk struct {
	Note   string `json:"note,omitempty"`
	At     int64  `json:"at"`
	Answer string `json:"answer,omitempty"` // "" | yes | no
}

type hubLFG struct {
	ID       string             `json:"id"`
	By       string             `json:"by"`
	Activity string             `json:"activity"`
	Title    string             `json:"title"`
	Note     string             `json:"note,omitempty"`
	Place    string             `json:"place,omitempty"`
	Slots    int                `json:"slots"`
	Voice    bool               `json:"voice,omitempty"`
	Scope    string             `json:"scope"`
	At       int64              `json:"at"`
	Until    int64              `json:"until"`
	Asks     map[string]*lfgAsk `json:"asks,omitempty"`
}

// Orgs: see hub_orgs.go for the types' behaviour.

type orgRank struct {
	ID    string          `json:"id"`
	Name  string          `json:"name"`
	Level int             `json:"level"` // 1..100, higher outranks lower
	Perms map[string]bool `json:"perms,omitempty"`
}

type orgMember struct {
	ID     string   `json:"id"`
	Rank   string   `json:"rank"`
	Roles  []string `json:"roles,omitempty"`
	Note   string   `json:"note,omitempty"`
	Joined int64    `json:"joined"`
}

type orgApplication struct {
	Note string `json:"note,omitempty"`
	At   int64  `json:"at"`
}

type orgBan struct {
	Handle string `json:"handle"`
	Reason string `json:"reason,omitempty"`
	By     string `json:"by"`
	At     int64  `json:"at"`
}

type orgPost struct {
	ID    string `json:"id"`
	By    string `json:"by"`
	Title string `json:"title"`
	Text  string `json:"text,omitempty"`
	Pin   bool   `json:"pin,omitempty"`
	At    int64  `json:"at"`
}

type opSlot struct {
	Role  string `json:"role"`
	Count int    `json:"count"`
}

type opRSVP struct {
	Answer string `json:"answer"` // yes | maybe | no
	Role   string `json:"role,omitempty"`
	At     int64  `json:"at"`
}

type orgOp struct {
	ID      string             `json:"id"`
	By      string             `json:"by"`
	Title   string             `json:"title"`
	Kind    string             `json:"kind,omitempty"`
	Start   int64              `json:"start"`
	Minutes int                `json:"minutes"`
	Place   string             `json:"place,omitempty"`
	Brief   string             `json:"brief,omitempty"`
	Slots   []opSlot           `json:"slots,omitempty"`
	RSVP    map[string]*opRSVP `json:"rsvp,omitempty"`
	Created int64              `json:"created"`
}

type orgStance struct {
	Stance string `json:"stance"`
	Note   string `json:"note,omitempty"`
	By     string `json:"by"`
	At     int64  `json:"at"`
}

type orgLedgerLine struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"` // in | out
	Amount int64  `json:"amount"`
	What   string `json:"what,omitempty"`
	Who    string `json:"who,omitempty"`
	By     string `json:"by"`
	At     int64  `json:"at"`
}

type hubOrg struct {
	ID         string                     `json:"id"`
	Name       string                     `json:"name"`
	Tag        string                     `json:"tag"`
	About      string                     `json:"about,omitempty"`
	Focus      []string                   `json:"focus,omitempty"`
	Recruiting string                     `json:"recruiting"` // open | apply | closed
	Color      string                     `json:"color"`
	Motd       string                     `json:"motd,omitempty"`
	Owner      string                     `json:"owner"`
	Created    int64                      `json:"created"`
	Ranks      []orgRank                  `json:"ranks"`
	RankSeq    int                        `json:"rankSeq"`
	Members    map[string]*orgMember      `json:"members"`
	Applied    map[string]*orgApplication `json:"applied,omitempty"`
	Invited    map[string]hubInvite       `json:"invited,omitempty"`
	Bans       map[string]*orgBan         `json:"bans,omitempty"`
	Posts      []*orgPost                 `json:"posts,omitempty"`
	Ops        []*orgOp                   `json:"ops,omitempty"`
	Stances    map[string]*orgStance      `json:"stances,omitempty"`
	Ledger     []*orgLedgerLine           `json:"ledger,omitempty"`
	LedgerBase int64                      `json:"ledgerBase,omitempty"` // sum of lines that were dropped for age
}

func (o *hubOrg) fix() {
	if o.Members == nil {
		o.Members = map[string]*orgMember{}
	}
	if o.Applied == nil {
		o.Applied = map[string]*orgApplication{}
	}
	if o.Invited == nil {
		o.Invited = map[string]hubInvite{}
	}
	if o.Bans == nil {
		o.Bans = map[string]*orgBan{}
	}
	if o.Stances == nil {
		o.Stances = map[string]*orgStance{}
	}
	for _, op := range o.Ops {
		if op.RSVP == nil {
			op.RSVP = map[string]*opRSVP{}
		}
	}
}

// ---- the service -----------------------------------------------------------

type hubService struct {
	mu   sync.Mutex
	path string // "" = kept in memory only
	d    hubData

	byHandle map[string]string // lower-case handle -> user id

	rev        int64
	wake       chan struct{} // closed and replaced whenever something changes
	seen       map[string]time.Time
	polls      map[string]int
	totalPolls int
	onl        map[string]bool

	dirty     bool
	saveTimer *time.Timer
	closed    bool
	full      bool       // the saved hub is over fileCap: nothing new until room is made
	fileCap   int        // bytes; maxHubFile unless a test sets it lower
	saveMu    sync.Mutex // one save at a time (they share a temporary file)

	clock       func() time.Time
	opLimit     *rateLimiter // operations, per account; nil = no limit
	pollLimit   *rateLimiter // state requests, per account; nil = no limit
	adminHandle string       // -hub mode: the account with this handle is the admin
	demo        *hubDemo     // nil outside demo mode
}

func newHubService() *hubService {
	h := &hubService{
		byHandle: map[string]string{},
		wake:     make(chan struct{}),
		seen:     map[string]time.Time{},
		polls:    map[string]int{},
		onl:      map[string]bool{},
		clock:    time.Now,
		fileCap:  maxHubFile,
	}
	h.d = hubData{V: 1, Name: hubDefaultName, Registration: hubRegistrationOn,
		Users: map[string]*hubUser{}, Parties: map[string]*hubParty{}, Orgs: map[string]*hubOrg{}}
	h.rev = time.Now().UnixMilli()
	h.opLimit = newRateLimiter(40, 500*time.Millisecond)   // bursts of 40, then 2 a second
	h.pollLimit = newRateLimiter(60, 100*time.Millisecond) // bursts of 60, then 10 a second
	return h
}

// openHubService loads the hub saved at path, or starts an empty one.
func openHubService(path string) (*hubService, error) {
	h := newHubService()
	h.path = path
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return h, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &h.d); err != nil {
		// Keep the unreadable file for the owner to look at, and start fresh.
		os.Rename(path, path+".broken")
		h.d = newHubService().d
		return h, nil
	}
	h.fixLoaded()
	h.full = len(b) > maxHubFile
	return h, nil
}

// fixLoaded makes a hub read from a file safe to run. The file may have been
// edited by hand, or cut short by a full disk: whatever does not fit together
// is dropped here, so that nothing later trips over it.
func (h *hubService) fixLoaded() {
	d := &h.d
	if d.Users == nil {
		d.Users = map[string]*hubUser{}
	}
	if d.Parties == nil {
		d.Parties = map[string]*hubParty{}
	}
	if d.Orgs == nil {
		d.Orgs = map[string]*hubOrg{}
	}
	if d.Name = cleanText(d.Name, 40); d.Name == "" {
		d.Name = hubDefaultName
	}
	d.Motd = cleanText(d.Motd, 200)
	if d.Registration != "closed" {
		d.Registration = hubRegistrationOn
	}
	d.Code = strings.ToUpper(strings.TrimSpace(d.Code))
	now := h.clock()

	// Accounts: every one needs an id and a handle nobody else has.
	for _, id := range sortedKeys(d.Users) {
		u := d.Users[id]
		if u == nil || id == "" {
			delete(d.Users, id)
			continue
		}
		u.ID = id
		u.fix()
		if !oneOf(u.Status, hubStatuses) {
			u.Status = "online"
		}
		key := strings.ToLower(u.Handle)
		if _, taken := h.byHandle[key]; taken || !reHandle.MatchString(u.Handle) {
			for n := 1; taken || !reHandle.MatchString(u.Handle); n++ {
				u.Handle = "Player_" + strconv.Itoa(n)
				key = strings.ToLower(u.Handle)
				_, taken = h.byHandle[key]
			}
		}
		h.byHandle[key] = id
	}
	if d.Users[d.Admin] == nil {
		d.Admin = ""
	}
	// Friends, requests and blocks only between accounts that exist, and
	// seen the same way from both sides.
	for _, u := range d.Users {
		for _, m := range []map[string]int64{u.Friends, u.ReqIn, u.ReqOut, u.Blocked} {
			for id, at := range m {
				if d.Users[id] == nil || id == u.ID || at == 0 {
					delete(m, id)
				}
			}
		}
	}
	for _, u := range d.Users {
		for id := range u.Friends {
			if d.Users[id].Friends[u.ID] == 0 {
				delete(u.Friends, id)
			}
		}
		for id := range u.ReqOut {
			if d.Users[id].ReqIn[u.ID] == 0 {
				delete(u.ReqOut, id)
			}
		}
		for id := range u.ReqIn {
			if d.Users[id].ReqOut[u.ID] == 0 {
				delete(u.ReqIn, id)
			}
		}
	}

	// Parties: members that exist, each player in one party at most.
	for id, p := range d.Parties {
		if p == nil {
			delete(d.Parties, id)
			continue
		}
		p.ID = id
		p.Members = dropNil(p.Members)
	}
	for _, id := range sortedKeys(d.Parties) {
		p := d.Parties[id]
		keep := p.Members[:0]
		for _, m := range p.Members {
			u := d.Users[m.ID]
			if u == nil || memberIn(keep, m.ID) {
				continue
			}
			if u.Party != id {
				if q := d.Parties[u.Party]; q != nil && q.member(u.ID) != nil {
					continue // they are in another party
				}
				u.Party = id
			}
			keep = append(keep, m)
		}
		p.Members = keep
		if len(p.Members) == 0 {
			delete(d.Parties, id)
			continue
		}
		if p.member(p.Leader) == nil {
			p.Leader = p.Members[0].ID
		}
		if p.Code = strings.ToUpper(strings.TrimSpace(p.Code)); p.Code == "" {
			p.Code = newCode(6)
		}
		if p.Invited == nil {
			p.Invited = map[string]hubInvite{}
		}
		for uid, inv := range p.Invited {
			u := d.Users[uid]
			if u == nil || p.member(uid) != nil {
				delete(p.Invited, uid)
				continue
			}
			u.PartyInv[id] = inv
		}
		if r := p.Ready; r != nil {
			if r.Answers == nil {
				r.Answers = map[string]bool{}
			}
			for uid := range r.Answers {
				if p.member(uid) == nil {
					delete(r.Answers, uid)
				}
			}
		}
		p.touched = now
	}
	for _, u := range d.Users {
		if p := d.Parties[u.Party]; p == nil || p.member(u.ID) == nil {
			u.Party = ""
		}
		for pid := range u.PartyInv {
			p := d.Parties[pid]
			if p == nil {
				delete(u.PartyInv, pid)
			} else if _, ok := p.Invited[u.ID]; !ok {
				delete(u.PartyInv, pid)
			}
		}
	}

	d.Beacons = dropNil(d.Beacons)
	d.LFG = dropNil(d.LFG)
	for _, l := range d.LFG {
		dropNilValues(l.Asks)
	}

	// Orgs: a usable rank ladder, members that exist, exactly one owner who
	// alone holds the top rank.
	for _, id := range sortedKeys(d.Orgs) {
		o := d.Orgs[id]
		if o == nil {
			delete(d.Orgs, id)
			continue
		}
		o.ID = id
		o.Posts, o.Ops, o.Ledger = dropNil(o.Posts), dropNil(o.Ops), dropNil(o.Ledger)
		o.fix()
		dropNilValues(o.Members)
		dropNilValues(o.Applied)
		dropNilValues(o.Bans)
		dropNilValues(o.Stances)
		if !ranksUsable(o.Ranks) {
			o.Ranks, o.RankSeq = defaultRanks(), 5
		}
		for mid, m := range o.Members {
			u := d.Users[mid]
			if u == nil {
				delete(o.Members, mid)
				continue
			}
			m.ID = mid
			if o.rank(m.Rank) == nil {
				m.Rank = o.lowest().ID
			}
			if !u.inOrg(id) {
				u.Orgs = append(u.Orgs, id)
			}
		}
		if o.Members[o.Owner] == nil {
			next := o.heir(h)
			if next == nil {
				delete(d.Orgs, id)
				continue
			}
			o.Owner = next.ID
		}
		top := o.top().ID
		for mid, m := range o.Members {
			if mid == o.Owner {
				m.Rank = top
			} else if m.Rank == top {
				m.Rank = o.second().ID
			}
		}
		for uid := range o.Applied {
			if d.Users[uid] == nil || o.Members[uid] != nil {
				delete(o.Applied, uid)
			}
		}
		for uid, inv := range o.Invited {
			u := d.Users[uid]
			if u == nil || o.Members[uid] != nil {
				delete(o.Invited, uid)
				continue
			}
			u.OrgInv[id] = inv
		}
		for _, op := range o.Ops {
			dropNilValues(op.RSVP)
			for uid := range op.RSVP {
				if o.Members[uid] == nil {
					delete(op.RSVP, uid)
				}
			}
		}
	}
	for _, o := range d.Orgs {
		for other := range o.Stances {
			if d.Orgs[other] == nil || other == o.ID {
				delete(o.Stances, other)
			}
		}
	}
	for _, u := range d.Users {
		keep := u.Orgs[:0]
		for _, oid := range u.Orgs {
			if o := d.Orgs[oid]; o != nil && o.Members[u.ID] != nil && !oneOf(oid, keep) {
				keep = append(keep, oid)
			}
		}
		u.Orgs = keep
		for oid := range u.OrgInv {
			o := d.Orgs[oid]
			if o == nil {
				delete(u.OrgInv, oid)
			} else if _, ok := o.Invited[u.ID]; !ok {
				delete(u.OrgInv, oid)
			}
		}
	}
}

func memberIn(list []*partyMember, id string) bool {
	for _, m := range list {
		if m.ID == id {
			return true
		}
	}
	return false
}

// ranksUsable says whether a loaded rank ladder can be worked with: two or
// more ranks, each with its own id and its own level from 1 to 100.
func ranksUsable(ranks []orgRank) bool {
	if len(ranks) < 2 || len(ranks) > maxOrgRanks {
		return false
	}
	ids, levels := map[string]bool{}, map[int]bool{}
	for _, r := range ranks {
		if r.ID == "" || ids[r.ID] || r.Level < 1 || r.Level > 100 || levels[r.Level] {
			return false
		}
		ids[r.ID], levels[r.Level] = true, true
	}
	return true
}

func dropNil[V any](list []*V) []*V {
	out := list[:0]
	for _, v := range list {
		if v != nil {
			out = append(out, v)
		}
	}
	return out
}

func dropNilValues[V any](m map[string]*V) {
	for k, v := range m {
		if v == nil {
			delete(m, k)
		}
	}
}

func (h *hubService) now() time.Time { return h.clock() }
func (h *hubService) ms() int64      { return h.clock().UnixMilli() }

// bump tells everyone waiting that something changed. Callers hold h.mu.
func (h *hubService) bump() {
	h.rev++
	close(h.wake)
	h.wake = make(chan struct{})
	h.markDirty()
}

func (h *hubService) markDirty() {
	if h.path == "" || h.closed {
		return
	}
	h.dirty = true
	if h.saveTimer == nil {
		h.saveTimer = time.AfterFunc(hubSaveDelay, h.saveNow)
	}
}

func (h *hubService) saveNow() {
	h.saveMu.Lock()
	defer h.saveMu.Unlock()
	h.mu.Lock()
	h.saveTimer = nil
	if !h.dirty || h.path == "" {
		h.mu.Unlock()
		return
	}
	h.dirty = false
	for id, t := range h.seen {
		if u := h.d.Users[id]; u != nil {
			u.Seen = t.UnixMilli()
		}
	}
	b, err := json.Marshal(&h.d)
	path := h.path
	h.full = len(b) > h.fileCap
	h.mu.Unlock()
	if err == nil {
		err = writeFileAtomic(path, b, 0o600)
	}
	if err != nil {
		h.mu.Lock()
		h.dirty = true
		h.mu.Unlock()
	}
}

// Close saves what is left and stops further saving.
func (h *hubService) Close() {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closed = true
	if h.saveTimer != nil {
		h.saveTimer.Stop()
		h.saveTimer = nil
	}
	h.dirty = h.path != ""
	h.mu.Unlock()
	h.saveNow()
}

// run does the housekeeping until ctx ends.
func (h *hubService) run(ctx context.Context) {
	every := hubJanitorEvery
	if h.demo != nil {
		every = time.Second
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.tick()
		}
	}
}

// tick expires what has run out of time and notices who went offline.
func (h *hubService) tick() {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	nowMs := now.UnixMilli()
	changed := false

	for id := range h.onl {
		if !h.isOnline(id) {
			delete(h.onl, id)
			if u := h.d.Users[id]; u != nil {
				if t, ok := h.seen[id]; ok {
					u.Seen = t.UnixMilli()
				}
			}
			changed = true
		}
	}
	if h.demo != nil && h.demoTick(now) {
		changed = true
	}
	keepB := h.d.Beacons[:0]
	for _, b := range h.d.Beacons {
		if nowMs >= b.Until || h.d.Users[b.By] == nil {
			changed = true
			continue
		}
		keepB = append(keepB, b)
	}
	h.d.Beacons = keepB
	keepL := h.d.LFG[:0]
	for _, l := range h.d.LFG {
		if nowMs >= l.Until || h.d.Users[l.By] == nil {
			changed = true
			continue
		}
		keepL = append(keepL, l)
	}
	h.d.LFG = keepL

	for _, p := range h.d.Parties {
		if r := p.Ready; r != nil {
			if !r.Done && nowMs >= r.Until {
				r.Done = true
				changed = true
			} else if r.Done && nowMs >= r.Until+hubReadyKeep.Milliseconds() {
				p.Ready = nil
				changed = true
			}
		}
		around := false
		for _, m := range p.Members {
			if h.isOnline(m.ID) {
				around = true
				break
			}
		}
		if around || p.touched.IsZero() {
			p.touched = now
		} else if now.Sub(p.touched) > hubPartyIdle {
			h.disbandParty(p)
			changed = true
		}
	}
	for _, o := range h.d.Orgs {
		keep := o.Ops[:0]
		for _, op := range o.Ops {
			if nowMs > op.Start+int64(op.Minutes)*60_000+hubOldOpKeep.Milliseconds() {
				changed = true
				continue
			}
			keep = append(keep, op)
		}
		o.Ops = keep
	}
	if changed {
		h.bump()
	}
}

// ---- presence ---------------------------------------------------------------

func (h *hubService) isOnline(id string) bool {
	if h.demo != nil && h.demo.online[id] {
		return true
	}
	if h.polls[id] > 0 {
		return true
	}
	t, ok := h.seen[id]
	return ok && h.now().Sub(t) < hubOnlineFor
}

// shownOnline is what other players see: hidden players look offline.
func (h *hubService) shownOnline(u *hubUser) bool {
	return u.Status != "hidden" && h.isOnline(u.ID)
}

func (h *hubService) touch(u *hubUser) {
	h.seen[u.ID] = h.now()
	if !h.onl[u.ID] {
		h.onl[u.ID] = true
		h.bump()
	}
}

// ---- accounts ---------------------------------------------------------------

var reHandle = regexp.MustCompile(`^[A-Za-z0-9_-]{3,24}$`)

func checkHandle(s string) (string, *hubErr) {
	s = strings.TrimSpace(s)
	if !reHandle.MatchString(s) {
		return "", errBad("A handle is 3 to 24 letters, numbers, - or _ (no spaces).")
	}
	return s, nil
}

// Register makes a new account. local is true for the helper that owns this
// hub (no join code needed); everyone else needs the hub's join code.
func (h *hubService) Register(handle, code string, local bool) (id, secret string, e *hubErr) {
	handle, e = checkHandle(handle)
	if e != nil {
		return "", "", e
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if !local {
		if h.d.Registration == "closed" {
			return "", "", errNo("This hub is not taking new players right now.")
		}
		want := h.d.Code
		if want == "" || subtle.ConstantTimeCompare([]byte(strings.ToUpper(strings.TrimSpace(code))), []byte(want)) != 1 {
			return "", "", &hubErr{Code: "bad-code", Msg: "That join code is not right. Ask the person who runs the hub for it."}
		}
	}
	if len(h.d.Users) >= maxHubUsers || h.full {
		return "", "", errLimit("This hub is full.")
	}
	if _, taken := h.byHandle[strings.ToLower(handle)]; taken {
		return "", "", errTaken("That handle is taken on this hub. Try another one.")
	}
	// On a hub-only server one handle names the admin. While there is an
	// admin nobody else gets it, whatever the admin is called by now.
	if !local && h.d.Admin != "" && h.adminHandle != "" && strings.EqualFold(h.adminHandle, handle) {
		return "", "", errTaken("That handle is taken on this hub. Try another one.")
	}
	secret = newSecret()
	u := &hubUser{ID: newID("u"), Handle: handle, Key: hashSecret(secret), Created: h.ms()}
	u.fix()
	h.d.Users[u.ID] = u
	h.byHandle[strings.ToLower(handle)] = u.ID
	// The helper that owns a hub runs it. (Its earlier account, if any, is
	// one it lost the key to.) A hub-only server names its admin by handle.
	if local || (h.d.Admin == "" && h.adminHandle != "" && strings.EqualFold(h.adminHandle, handle)) {
		h.d.Admin = u.ID
	}
	if h.demo != nil {
		h.demoWelcome(u)
	}
	h.bump()
	return u.ID, secret, nil
}

// auth checks "<id>.<secret>" and returns the user id, or "".
func (h *hubService) auth(token string) string {
	id, secret, ok := strings.Cut(token, ".")
	h.mu.Lock()
	var key string
	if u := h.d.Users[id]; ok && u != nil {
		key = u.Key
	}
	h.mu.Unlock()
	got := hashSecret(secret)
	if key == "" {
		// Compare anyway so a wrong id costs the same time as a wrong secret.
		subtle.ConstantTimeCompare([]byte(got), []byte(got))
		return ""
	}
	if subtle.ConstantTimeCompare([]byte(got), []byte(key)) != 1 {
		return ""
	}
	return id
}

func (h *hubService) isAdmin(u *hubUser) bool {
	return u != nil && h.d.Admin != "" && h.d.Admin == u.ID
}

func (h *hubService) userByHandle(handle string) *hubUser {
	id, ok := h.byHandle[strings.ToLower(strings.TrimSpace(handle))]
	if !ok {
		return nil
	}
	return h.d.Users[id]
}

// ensureCode makes sure the hub has a join code and returns it.
func (h *hubService) ensureCode() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.d.Code == "" {
		h.d.Code = newCode(8)
		h.markDirty()
	}
	return h.d.Code
}

func (h *hubService) hello() map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	return map[string]any{
		"ok": true, "name": h.d.Name, "motd": h.d.Motd, "version": version, "api": hubAPI,
		"needsCode": true, "registration": h.d.Registration, "users": len(h.d.Users),
	}
}

// ---- notices ----------------------------------------------------------------

func (h *hubService) notify(u *hubUser, kind, text string, ref map[string]string) {
	if u == nil || u.Bot {
		return
	}
	u.NoticeSeq++
	u.Notices = append(u.Notices, hubNotice{ID: u.NoticeSeq, At: h.ms(), Kind: kind, Text: text, Ref: ref})
	if len(u.Notices) > maxNotices {
		u.Notices = u.Notices[len(u.Notices)-maxNotices:]
	}
}

// ---- small helpers ----------------------------------------------------------

func randomChars(n int, alphabet string) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(b)
}

// newID returns a random id such as "u7k2m9x4qa3f". Both alphabets have 32
// letters, so every letter is equally likely.
func newID(prefix string) string { return prefix + randomChars(11, hubIDAlphabet) }
func newCode(n int) string       { return randomChars(n, hubCodeAlphabet) }

func newSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

func cutRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:max]))
}

func dropRune(r rune) bool {
	// Control characters, invisible formatting marks (including the ones
	// that reverse text direction), private-use and broken characters.
	return r == utf8.RuneError || unicode.Is(unicode.Cc, r) || unicode.Is(unicode.Cf, r) ||
		unicode.Is(unicode.Co, r) || unicode.Is(unicode.Cs, r) || r == '\u2028' || r == '\u2029'
}

// cleanText makes one line of player-typed text safe to keep: no control or
// invisible characters, single spaces, trimmed, at most max characters.
func cleanText(s string, max int) string {
	if len(s) > max*8+64 {
		s = s[:max*8+64]
	}
	var b strings.Builder
	space := false
	for _, r := range s {
		if unicode.IsSpace(r) {
			space = true
			continue
		}
		if dropRune(r) {
			continue
		}
		if space && b.Len() > 0 {
			b.WriteByte(' ')
		}
		space = false
		b.WriteRune(r)
	}
	return cutRunes(b.String(), max)
}

// cleanBlock is cleanText for longer text that may have line breaks.
func cleanBlock(s string, max int) string {
	if len(s) > max*8+64 {
		s = s[:max*8+64]
	}
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	var lines []string
	blank := 0
	for _, line := range strings.Split(s, "\n") {
		line = cleanText(line, max)
		if line == "" {
			blank++
			if blank > 1 || len(lines) == 0 {
				continue
			}
		} else {
			blank = 0
		}
		lines = append(lines, line)
		if len(lines) >= 200 {
			break
		}
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return cutRunes(strings.Join(lines, "\n"), max)
}

func oneOf(v string, list []string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func lessFold(a, b string) bool {
	la, lb := strings.ToLower(a), strings.ToLower(b)
	if la != lb {
		return la < lb
	}
	return a < b
}

// ---- rate limits -------------------------------------------------------------

// rateLimiter is a token bucket per key (an address or an account): each key
// may spend up to burst at once and earns one back every per.
type rateLimiter struct {
	mu    sync.Mutex
	burst float64
	per   time.Duration
	m     map[string]*rateBucket
	now   func() time.Time
}

type rateBucket struct {
	tokens float64
	at     time.Time
}

func newRateLimiter(burst int, per time.Duration) *rateLimiter {
	return &rateLimiter{burst: float64(burst), per: per, m: map[string]*rateBucket{}, now: time.Now}
}

func (l *rateLimiter) bucket(key string) *rateBucket {
	now := l.now()
	b := l.m[key]
	if b == nil {
		if len(l.m) >= maxLimiterKeys {
			// Forget keys that have long been quiet. If that frees too
			// little, start over: better than growing without end.
			for k, x := range l.m {
				if now.Sub(x.at) > time.Duration(l.burst)*l.per {
					delete(l.m, k)
				}
			}
			if len(l.m) > maxLimiterKeys/2 {
				l.m = map[string]*rateBucket{}
			}
		}
		b = &rateBucket{tokens: l.burst, at: now}
		l.m[key] = b
		return b
	}
	b.tokens += float64(now.Sub(b.at)) / float64(l.per)
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.at = now
	return b
}

func (l *rateLimiter) waitFor(b *rateBucket) time.Duration {
	return time.Duration((1 - b.tokens) * float64(l.per))
}

// waitSecs turns a wait into the whole seconds a player is told (at least 1).
func waitSecs(d time.Duration) int {
	if d < 0 {
		d = 0
	}
	return int(d/time.Second) + 1
}

// take spends one token. When none is left it reports how long to wait.
func (l *rateLimiter) take(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.bucket(key)
	if b.tokens < 1 {
		return false, l.waitFor(b)
	}
	b.tokens--
	return true, 0
}

// give hands a token back (the request turned out not to count).
func (l *rateLimiter) give(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if b := l.m[key]; b != nil && b.tokens < l.burst {
		b.tokens++
	}
}
