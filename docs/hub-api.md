# Verse Companion social hub: API for the tablet app

## Changes since the first version

### Second version: hardening pass and automated tests (December 2026)

No route, operation name, field name or error code changed. What the tablet
app can notice:

* **Arguments are checked strictly.** An argument name the operation does not
  have, a value of the wrong kind, or anything after the JSON is refused with
  `bad-request`, "The request was not understood." (Before, unknown names were
  ignored.) Three edits accept and ignore what the state shows, so you can send
  an edited copy back: `org.ranks` (`members` of a rank), `org.post` (`by`,
  `at`) and `org.op` (`by`, `rsvps`, `my`, `yes`, `maybe`, `no`, and `taken`
  of a slot).
* **`org.set` is all or nothing.** When one field is refused, none is changed.
* **Limits per account**, refused with code `rate` and `wait` (seconds):
  40 operations at once, then 2 a second ("That is a lot of taps at once. Wait
  a moment and try again."). The helper's own state requests are limited too
  (60 at once, then 10 a second; 3 held open): "Too many requests for this
  account. Try again in a moment."
* **`wait` is exact now** (it was a second or two too long), and one second
  reads "Too many requests. Try again in a second."
* **New refusals with code `limit`:** "*Handle* has too many open invites
  right now." (50 open party invites, or 50 open org invites, per player) and
  "This hub is out of space. Ask the person who runs it to clear out old
  things." (the saved hub passed 32 MB: looking, leaving, closing and removing
  still work, new accounts get "This hub is full.").
* **Boards are capped.** `beacons` and `lfg` hold at most 200 entries each:
  the player's own always, then the newest.
* **Coming back is quicker.** After `offline`, `conn.state` returns to `ok`
  with the first try that works (before, up to 25 seconds later).
* **Hosting.** `conn.hosting.error` (and code `port`) can also say "Could not
  read the certificate files named in the settings (hubCert and hubKey)."
  When a shared hub stops by itself, a `data` event for `hub` follows.
* **`-hub` servers.** While there is an admin, nobody else can take the
  handle named in `hubAdminHandle` (`conflict`, "That handle is taken on this
  hub. Try another one.").

Only for whoever shares a hub (the port other helpers reach):

* Per network address: 240 requests at once, then 20 a second; 10 wrong join
  codes, then one a minute ("Too many wrong join codes. Try again later."; the
  right code is refused as well while that lasts); 10 new accounts, then one
  every 6 minutes; 20 wrong account keys, then one every 3 seconds.
* A POST must be `Content-Type: application/json` (HTTP 415 otherwise), may be
  64 KB at most (413, `too-large`) and may hold nothing the hub does not know
  (400). Requests with an `Origin` header, or a `Sec-Fetch-Site` other than
  `none`, are refused (403, `origin`): web pages cannot talk to a hub.
* At most 2048 connections, 64 from one address.
* `X-Forwarded-For` counts only with `"hubTrustProxy": true`, only its last
  entry, and only when the connection comes from the same machine or a
  private network. Otherwise it is ignored.
* A hub file that reads but does not fit together (edited by hand) is put
  right when it is loaded.

Only for a helper that joins somebody else's hub:

* From what that hub says about itself the helper keeps a name, a message, a
  player count and `open` or `closed`, whatever else is sent. A part hash
  longer than 64 characters is ignored (the part is then fetched in full).

The success examples of `/api/hub/join`, `/api/hub/host` and `/api/hub/test`
were checked against a real run of two helpers: the fields are as shown.

Every later change to a route, an operation, a field name or an error message
is listed here, newest first, so you can catch up without re-reading the rest.

---

**Status of this document.** First version, written from the Go code and from
a real `-demo` run. The JSON examples are pasted from that run, shortened only
where marked with `…`. Three exceptions: the *success* answers of
`/api/hub/join`, `/api/hub/host` and `/api/hub/test` cannot be produced in
demo mode, so those three examples are written from the code (addresses and
names in them are placeholders). They have since been checked against a real run of two
helpers: the fields are exactly as shown. The hardening pass and the automated
tests are done; what they changed is listed above. One addition is already planned and will be announced above when it
lands: a way to fetch only the changed parts of the state (section 4). It will
be an addition; nothing described here is planned to be removed.

Contents:

1. [What the hub is](#1-what-the-hub-is)
2. [Basics: calling, answers, errors](#2-basics-calling-answers-errors)
3. [Routes](#3-routes)
4. [Change notification](#4-change-notification)
5. [The state, part by part](#5-the-state-part-by-part)
6. [Operations](#6-operations)
7. [Notices](#7-notices)
8. [Errors](#8-errors)
9. [Limits](#9-limits)
10. [Demo mode](#10-demo-mode)
11. [Flows: first run, hosting, joining, hub-only](#11-flows)
12. [Hosting a hub for friends (plain words)](#12-hosting-a-hub-for-friends)
13. [Things that are easy to get wrong](#13-things-that-are-easy-to-get-wrong)
14. [Appendix A: every message a player can see](#appendix-a-every-message-a-player-can-see)
15. [Appendix B: the hub-to-hub protocol](#appendix-b-the-hub-to-hub-protocol)
16. [Appendix C: settings in config.json](#appendix-c-settings-in-configjson)

---

## 1. What the hub is

The social hub holds friends, parties, help beacons, a group finder, orgs and
notices. There is no central server. Every helper (the program on the gaming
PC) carries its own hub and uses exactly one hub at a time:

| Mode | What it is | Saved? |
|---|---|---|
| `demo` | A made-up hub with fictional players and orgs (helper started with `-demo`). | No, memory only. |
| `local` | The hub built into this helper. The default. Alone on it until the player hosts. | Yes, `data/hub/hub.json`. |
| `remote` | Somebody else's hub, reached over the network. | On the other side. |

A player can let friends reach their built-in hub ("hosting"). Friends then
"join" it from their own helpers with an address and a join code. `-hub` runs
only a hub, with no game link and no tablet app, for a small server.

The tablet never talks to a hub directly. It only calls its own helper on
`/api/hub/*`, and the helper does the rest. The account on a hub belongs to
the helper (the PC), so every tablet paired with the same helper shares it.

**Privacy rule.** The hub never receives game telemetry. Everything on it was
typed or picked by a player: handle, status line, the place they chose, ships
they listed. The front end must keep it that way: never fill a hub field from
the live game data without the player choosing to.

**Online** means "this player's helper is connected to the hub", not "the
tablet is open". A player stays online while the helper runs, and for 45
seconds after its last contact.

---

## 2. Basics: calling, answers, errors

All `/api/hub/*` routes need the tablet's pairing token, like the rest of the
tablet API: header `Authorization: Bearer <token>` (or `?token=<token>`).
`api()` in `web/js/core.js` does this for you.

```js
import { api, on } from './core.js';

const view = await api('/api/hub/state');                 // GET
const r = (await api('/api/hub/do', { body: { op: 'party.say', a: { text: 'Hello' } } })).r;
```

Bodies are JSON. Answers are JSON, always with `ok`.

### Success

```json
{"ok":true,"r":{"partyId":"pfc4ijmcbxru"}}
```

### The hub said no (HTTP 200, `ok` is false)

```json
{"code":"conflict","error":"You are already in a party. Leave it first.","ok":false}
```

* `error` is a full sentence written for the player. Show it as it is.
* `code` is for programs (section 8).
* `wait` (seconds, whole number) is present only with code `rate`.

`api()` throws on these: `e.message` is the sentence, `e.data.code` the code,
`e.data.wait` the wait, `e.status` is 200.

### The request itself was wrong (HTTP 4xx/5xx, no `code`)

| Status | Body | When |
|---|---|---|
| 400 | `{"error":"Could not read the request.","ok":false}` | Body is not JSON, is empty where one is needed, or is too large. |
| 401 | `{"error":"This device is not paired.","ok":false}` | Missing or unknown pairing token. |
| 500 | `{"error":"Could not save settings: …","ok":false}` | The helper could not write `config.json` (join, leave, host). |

### Conventions

* **Timestamps** are whole numbers of **milliseconds** since 1970 (use
  `new Date(at)`): `at`, `until`, `since`, `seen`, `created`, `joined`,
  `start`. They come from the clock of the machine that runs the hub.
* **Durations**: `minutes` are minutes. `wait` is seconds. Nothing else.
* **Ids** are opaque strings such as `uaeg5n78pc27`. Do not parse them.
* **Text** is cleaned by the hub: control and invisible characters are
  removed, runs of spaces become one space, the ends are trimmed, and text
  longer than its limit is **cut, not refused**. Set `maxlength` on inputs so
  players are not surprised. Limits count characters. Multi-line fields (`bio`,
  org `about`, announcement `text`, operation `brief`) keep line breaks (`\n`),
  at most one empty line in a row.
* **Lists are never `null`**, they are `[]` when empty. Fields that can be
  `null` say so below.
* **A "brief"** is the short form of a player used all over the state:
  `{"id":"uk2dhet8wfip","handle":"Kestrel-9","display":"Kestrel"}`.
  `display` is free text and may be `""`: fall back to `handle`. A player whose
  account is gone shows as `{"id":"","handle":"(gone)","display":""}`.
* **A handle** is 3 to 24 of `A-Z a-z 0-9 _ -`, unique on a hub (ignoring
  upper/lower case). It is the player's identity on that hub.

---

## 3. Routes

| Route | What it does |
|---|---|
| `GET /api/hub/state` | Everything the Social and Org screens show. |
| `POST /api/hub/do` | Do one operation (section 6). |
| `POST /api/hub/account` | Create the player's account on the hub in use. |
| `POST /api/hub/join` | Switch to somebody else's hub. |
| `POST /api/hub/leave` | Go back to the built-in hub. |
| `POST /api/hub/host` | Start or stop sharing the built-in hub. |
| `POST /api/hub/test` | Ask a hub who it is, without joining. |

### GET /api/hub/state

No body. Always answers 200 (when paired):

```json
{
  "ok": true,
  "rev": 4,
  "state": { "hub": {…}, "me": {…}, "friends": […], "requests": {…}, "blocked": […],
             "party": null, "partyInvites": […], "beacons": […], "lfg": […],
             "orgInvites": […], "notices": {…}, "orgs": […] },
  "conn": {
    "mode": "demo",
    "state": "ok",
    "detail": "",
    "url": "",
    "handle": "Test_Pilot",
    "hosting": { "on": false, "port": 8815, "code": "", "addresses": ["192.0.2.2"],
                 "https": false, "error": "", "canHost": false }
  }
}
```

| Field | Type | Meaning |
|---|---|---|
| `rev` | number | Goes up by one or more whenever anything in this answer changes. Starts again from a small number when the helper restarts. |
| `state` | object | The parts of section 5. **Which parts are present depends on `conn.state`**, see below. |
| `conn.mode` | `"demo"` \| `"local"` \| `"remote"` | Which hub is in use. |
| `conn.state` | `"ok"` \| `"connecting"` \| `"offline"` \| `"needs-account"` \| `"refused"` | See below. |
| `conn.detail` | string | A sentence for the player when `state` is `offline` or `refused` (and with `needs-account` when the hub could not be reached). Otherwise `""`. |
| `conn.url` | string | The other hub's address in `remote` mode, else `""`. |
| `conn.handle` | string | The handle of this helper's account on the hub in use, `""` when there is none. |
| `conn.hosting.on` | boolean | The built-in hub is being shared right now. |
| `conn.hosting.port` | number | The port it is shared on (or would be). Default 8766. |
| `conn.hosting.code` | string | The join code of the built-in hub. `""` in `demo` and `remote` mode, and `""` until hosting was switched on for the first time. |
| `conn.hosting.addresses` | string[] | This PC's addresses on the local network (IPv4). Friends on the same network use `http://<address>:<port>`. |
| `conn.hosting.https` | boolean | Shared over HTTPS (a certificate is set in `config.json`). Only meaningful while `on` is true. |
| `conn.hosting.error` | string | Why sharing failed or stopped, `""` when all is well. |
| `conn.hosting.canHost` | boolean | True only in `local` mode. Hide the hosting switch otherwise. |

`conn.state` and what `state` holds:

| `conn.state` | Meaning | `state` holds |
|---|---|---|
| `needs-account` | No account on this hub yet. Ask for a handle. | Only `hub`, in a short form (below). `{}` if the hub could not be reached (`conn.detail` says why). |
| `connecting` | Account known, first copy not fetched yet. Normally passes in well under a second. | `{}` |
| `ok` | In step with the hub. | All parts. |
| `offline` | The (remote) hub cannot be reached. The helper keeps retrying by itself, every 2 to 30 seconds. | The last copy it had (may be old), or `{}`. |
| `refused` | The hub does not know this account any more (removed by the hub's admin, or the hub was reset). The player can make a new account with `POST /api/hub/account`. | The last copy it had, or `{}`. |

So: **treat every part as optional** and look at `conn.state` first.

Before there is an account, `state.hub` is the short form:

```json
{"conn":{"detail":"","handle":"","hosting":{"addresses":["192.0.2.2"],"canHost":false,"code":"","error":"","https":false,"on":false,"port":8815},"mode":"demo","state":"needs-account","url":""},"ok":true,"rev":2,"state":{"hub":{"admin":false,"demo":true,"motd":"Everything on this hub is made up: the players, the orgs and the posts.","name":"Demo hub","registration":"open","users":10}}}
```

The answer is the whole state every time (about 13 KB right after joining the
demo, 22 KB with three orgs).

### POST /api/hub/do

Body, at most 64 KB:

```json
{"op":"friend.add","a":{"handle":"Juno_Wraith"}}
```

`a` holds the operation's arguments and may be left out when there are none
(`{"op":"party.leave"}`).

Answer: `{"ok":true,"r":{…}}`. `r` is always an object, `{}` when the
operation has nothing to return. When the hub refuses: HTTP 200 with
`ok:false` (section 2). Without an account:

```json
{"code":"no-account","error":"Choose a handle first.","ok":false}
```

When this route answers `ok:true` the helper has already refreshed its copy,
so a `GET /api/hub/state` right after shows the result (a `data` event for
`hub` is sent as well).

In `remote` mode the call goes over the network: allow for a few seconds, and
for the codes `offline`, `rate` and `auth` (section 8).

### POST /api/hub/account

Creates the account on the hub in use. Body (at most 4 KB):

```json
{"handle":"Test_Pilot"}
```

| Field | Meaning |
|---|---|
| `handle` | 3 to 24 of `A-Z a-z 0-9 _ -`. |
| `code` | The hub's join code. Only needed in `remote` mode (the built-in and the demo hub do not ask their own player for one). |

Answer:

```json
{"handle":"Test_Pilot","id":"uaeg5n78pc27","ok":true}
```

After this `conn.state` is `ok` and the full state is there.

Refusals (HTTP 200):

| Code | Message |
|---|---|
| `bad-request` | A handle is 3 to 24 letters, numbers, - or _ (no spaces). |
| `conflict` | That handle is taken on this hub. Try another one. |
| `conflict` | This helper already has an account on this hub (Test_Pilot). You can rename it instead. |
| `limit` | This hub is full. |
| `bad-code` | That join code is not right. Ask the person who runs the hub for it. *(remote)* |
| `not-allowed` | This hub is not taking new players right now. *(remote)* |
| `rate`, `offline`, `not-hub` | *(remote)* see section 8. |

When an account exists but the hub refuses it (`conn.state` is `refused`),
this route makes a fresh one. To rename, use the `me.rename` operation.

### POST /api/hub/join

Switches this helper to somebody else's hub. Body (at most 4 KB):

```json
{"url":"http://192.168.1.20:8766","code":"YF7ZDBKC","handle":"Test_Pilot"}
```

| Field | Meaning |
|---|---|
| `url` | The hub's address. `http://` is assumed when no scheme is given. Only `http` and `https`; no spaces, no user name, no `?` or `#`; at most 200 characters. |
| `code` | The join code. Not needed when this helper already has an account there from an earlier visit. Upper or lower case both work. |
| `handle` | The handle to register. Not needed when an account already exists there. |

Answer:

```json
{"ok":true,"url":"http://192.168.1.20:8766","name":"Friday crew","handle":"Test_Pilot"}
```

`url` is the tidied address (host in lower case, no trailing `/`), `name` the
hub's name. After this, `conn.mode` is `remote` and `state` is the other hub's.

Refusals (HTTP 200):

| Code | Message |
|---|---|
| `not-allowed` | Demo mode uses a made-up hub. Start the helper without -demo to join a real one. |
| `not-allowed` | You are hosting a hub. Stop hosting before you join another one. |
| `bad-address` | A hub address looks like http://203.0.113.5:8766 or https://hub.example.org |
| `offline` | Cannot reach the hub. Check the address, and that the hub is running. |
| `not-hub` | That address did not answer like a Verse Companion hub. |
| `version` | That hub speaks a different version. Both sides need the same version of Verse Companion. |
| `needs-handle` | Choose a handle for this hub. *(no account there yet and `handle` was empty: ask for one and call again)* |
| `bad-code` | That join code is not right. Ask the person who runs the hub for it. |
| `not-allowed` | This hub is not taking new players right now. |
| `bad-request` | A handle is 3 to 24 letters, numbers, - or _ (no spaces). |
| `conflict` | That handle is taken on this hub. Try another one. |
| `limit` | This hub is full. |
| `rate` | Too many wrong join codes. Try again later. / Too many new accounts from this address. Try again later. / Too many requests. Try again in N seconds. *(with `wait`)* |

Captured in demo mode:

```json
{"code":"not-allowed","error":"Demo mode uses a made-up hub. Start the helper without -demo to join a real one.","ok":false}
```

### POST /api/hub/leave

No body needed. Goes back to the built-in hub. The account on the other hub is
kept in `config.json`, so joining it again later needs no code and no handle.
Always answers:

```json
{"ok":true}
```

(also when the helper was not on another hub; then nothing happens).

### POST /api/hub/host

Starts or stops sharing the built-in hub. Body (at most 4 KB):

```json
{"on":true,"name":"Friday crew","port":8766}
```

| Field | Meaning |
|---|---|
| `on` | `true` to share, `false` to stop. |
| `name` | Optional, with `on:true`: a new name for the hub, up to 40 characters. |
| `port` | Optional: 1024 to 65535, and not the port tablets use. Left out or 0 = keep the saved port (8766 unless changed). |

Answer:

```json
{"ok":true,"hosting":{"on":true,"port":8766,"code":"YF7ZDBKC","addresses":["192.168.1.20"],"https":false,"error":"","canHost":true}}
```

`hosting` has the same shape as `conn.hosting`. The choice is remembered: the
helper shares again the next time it starts. Stopping answers the same shape
with `"on":false`; the code stays the same for next time.

Refusals (HTTP 200):

| Code | Message |
|---|---|
| `not-allowed` | Demo mode uses a made-up hub that cannot be shared. Start the helper without -demo to host. |
| `not-allowed` | You are connected to someone else's hub. Leave it first, then host your own. |
| `bad-request` | Pick a port between 1024 and 65535. |
| `bad-request` | That port is the one tablets use. Pick a different one for the hub. |
| `port` | Could not open port 8766. Something else may be using it. |

### POST /api/hub/test

Asks a hub who it is, without joining or changing anything. Works in every
mode. Body (at most 4 KB): `{"url":"192.168.1.20:8766"}`.

Answer:

```json
{"ok":true,"url":"http://192.168.1.20:8766","name":"Friday crew","motd":"","version":"0.2.0",
 "sameVersion":true,"needsCode":true,"registration":"open","users":4,"haveAccount":false,"encrypted":false}
```

| Field | Type | Meaning |
|---|---|---|
| `url` | string | The tidied address. Pass this one to `/api/hub/join`. |
| `name`, `motd` | string | The hub's name and message of the day. |
| `version` | string | The other side's program version. |
| `sameVersion` | boolean | False = joining will be refused with code `version`. |
| `needsCode` | boolean | Always true in this version. |
| `registration` | `"open"` \| `"closed"` | Closed = no new accounts for now. |
| `users` | number | Accounts on that hub. |
| `haveAccount` | boolean | This helper already has an account saved for that address: no code or handle needed to join. |
| `encrypted` | boolean | The address is `https://`. Show a warning when false and the address is not on the local network. |

Refusals (HTTP 200), all captured:

```json
{"code":"offline","error":"Cannot reach the hub. Check the address, and that the hub is running.","ok":false}
{"code":"bad-address","error":"A hub address looks like http://203.0.113.5:8766 or https://hub.example.org","ok":false}
{"code":"not-hub","error":"That address did not answer like a Verse Companion hub.","ok":false}
```

---

## 4. Change notification

The helper's event stream (`GET /api/events`, already wired up in `core.js`)
sends a `data` event whenever the hub view changed:

```
event: data
data: [{"seq":50,"key":"hub","rev":50}]
```

`core.js` turns each entry into `emit('data:' + key, entry)`, so:

```js
on('data:hub', (c) => { if (!view || c.rev > view.rev) reload(); });
on('online', (up) => { if (up) reload(); });   // the stream reconnected: always refetch

async function reload() { view = await api('/api/hub/state'); render(view); }
```

* `rev` in the event is the `rev` that `GET /api/hub/state` returns at that
  moment (or a later one).
* `rev` starts over when the helper restarts, so refetch without comparing
  when the stream reconnects.
* Events arrive for every change: your own operations, other players, the
  connection (`conn`), hosting switched on or off.
* Several quick changes may arrive as several entries; one refetch covers all.

**Refetching only what changed.** Not possible in this first version:
`GET /api/hub/state` always returns everything. The planned addition (it will
be listed under "Changes since the first version" when it is in): the answer
gains a `hashes` object with one short hash per part, and the tablet may send
back the hashes it has (`?have=…`) to get only the parts that differ. Code
written against the full answer will keep working.

---

## 5. The state, part by part

`state` in `GET /api/hub/state`. All parts are present when `conn.state` is
`ok`. Examples are real, from the demo run.

| Part | Type | What |
|---|---|---|
| `hub` | object | The hub itself. |
| `me` | object | The player's own profile. |
| `friends` | array | Friends with presence. |
| `requests` | object | Friend requests in and out. |
| `blocked` | array | Players the player blocked. |
| `party` | object or `null` | The party the player is in. |
| `partyInvites` | array | Party invites waiting for an answer. |
| `beacons` | array | Help calls the player may see. |
| `lfg` | array | Group finder posts the player may see. |
| `orgInvites` | array | Org invites waiting for an answer. |
| `notices` | object | The notice list and unread count. |
| `orgs` | array | One entry per org the player is in (0 to 3), sorted by name. |

### hub

```json
{"admin":true,"api":1,"demo":true,"motd":"Everything on this hub is made up: the players, the orgs and the posts.","name":"Demo hub","online":9,"registration":"open","users":11}
```

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Hub name. |
| `motd` | string | Message of the day, may be `""`. |
| `users` | number | Accounts on the hub. |
| `online` | number | Players shown as online (hidden ones not counted). **Missing in the short form** before there is an account. |
| `admin` | boolean | This player runs the hub: show the admin tools (`admin.*` operations). |
| `registration` | `"open"` \| `"closed"` | Whether new accounts can be made. |
| `api` | number | Protocol version (1). **Missing in the short form.** |
| `demo` | boolean | The made-up hub. Show a "this is not real" hint. |

### me

```json
{"activity":"Mining run","admin":true,"bio":"Just trying the demo.","created":1797838034317,"display":"Tess","handle":"Test_Pilot","id":"uaeg5n78pc27","open":true,"orgIds":["oqg9txxbrx9u","o5e3429xuttc","ohc6tsciw6f6"],"partyId":"p2r93fq39mg6","place":"Aaron Halo","ship":"Prospector","ships":["Prospector","Cutlass Black"],"status":"busy"}
```

| Field | Type | Meaning |
|---|---|---|
| `id` | string | The player's id on this hub. |
| `handle` | string | Unique name on this hub. |
| `display` | string | Free display name, may be `""`. |
| `status` | `"online"` \| `"busy"` \| `"away"` \| `"hidden"` | The player's own setting. `hidden` = others see them as offline. |
| `activity`, `place`, `ship` | string | What they are doing, where, in what. Typed or picked by the player. May be `""`. |
| `bio` | string | Up to 300 characters, may have line breaks. |
| `open` | boolean | True = anyone on the hub may send a party invite. False = only friends and org-mates. |
| `ships` | string[] | The ships the player listed (their "hangar" for org fleet lists). |
| `created` | ms | When the account was made. |
| `admin` | boolean | Same as `hub.admin`. |
| `partyId` | string | Id of the party the player is in, `""` when none. |
| `orgIds` | string[] | Ids of the player's orgs, in the order joined. |

### Profile fields (used by friends, party members and org members)

Every entry of `friends`, `party.members` and `orgs[].members` starts with the
same profile fields:

| Field | Type | Meaning |
|---|---|---|
| `id`, `handle`, `display` | string | As in a brief. |
| `online` | boolean | Shown as online. |
| `status` | `"online"` \| `"busy"` \| `"away"` \| `"offline"` | `offline` whenever `online` is false (also for hidden players). Never `"hidden"` here. |
| `seen` | ms | When they were last online. `0` while online, and `0` when not known (hidden players, or never connected). |
| `activity`, `place`, `ship`, `bio` | string | From their profile. |
| `open` | boolean | They take party invites from anyone. |

### friends

Array, online friends first, then by handle (ignoring case). Each entry is the
profile fields plus:

| Field | Type | Meaning |
|---|---|---|
| `ships` | string[] | Their listed ships. |
| `since` | ms | Friends since. |
| `party` | object or `null` | The party they are in: `{"id","name","open","size","mine"}`. `open` true = you may join without an invite (`party.join` with `partyId`). `size` = members. `mine` true = it is your party too. |

```json
{"activity":"Waiting on the refinery","bio":"","display":"","handle":"MoleRat","id":"u6qtjk4zsbkd","online":true,"open":true,"party":{"id":"p2r93fq39mg6","mine":false,"name":"Halo run","open":true,"size":3},"place":"ARC-L1 Wide Forest Station","seen":0,"ship":"Prospector","ships":["Prospector","ROC"],"since":1797838034317,"status":"busy"}
{"activity":"Hauling","bio":"Slow and steady.","display":"Tibbs","handle":"OldManTibbs","id":"uex2k6zzugnd","online":false,"open":true,"party":null,"place":"Lorville","seen":1797827218307,"ship":"Caterpillar","ships":["Caterpillar","Hull A"],"since":1797838034317,"status":"offline"}
```

### requests

`{"in":[…],"out":[…]}`: friend requests to the player and from the player.
Each entry is a brief plus `at` (ms). Newest first.

```json
{"in":[],"out":[{"at":1797838053787,"display":"Juno","handle":"Juno_Wraith","id":"u76sbr5ggs3m"}]}
```

Answer an incoming one with `friend.answer`, take back an outgoing one with
`friend.remove`.

### blocked

Array of briefs plus `at` (ms, when blocked). Newest first.

```json
[{"at":1797838187153,"display":"Nova","handle":"Nova_Finch","id":"uibuqfvu32k2"}]
```

### party

`null` when the player is in no party. Otherwise:

```json
{
  "id": "p2r93fq39mg6", "name": "Halo run", "code": "9CEG3Z",
  "leader": "ukzdbr9d9iic", "iLead": false,
  "objective": "Fill the MOLE twice, refine at ARC-L1",
  "rally": "ARC-L1 Wide Forest Station", "voice": "Voice: org channel 2",
  "open": true, "created": 1797838018307,
  "members": [
    {"activity":"Mining run","bio":"Rocks, mostly. Runs the Deep Works.","display":"Vex","handle":"Vex_Ardent","id":"ukzdbr9d9iic","joined":1797838018307,"leader":true,"me":false,"note":"","online":true,"open":true,"place":"Aaron Halo","ready":true,"role":"MOLE pilot","seen":0,"ship":"MOLE","squad":"Dig","status":"online"},
    {"activity":"Mining run","bio":"Just trying the demo.","display":"Tess","handle":"Test_Pilot","id":"uaeg5n78pc27","joined":1797838067826,"leader":false,"me":true,"note":"First time on a MOLE","online":true,"open":true,"place":"Aaron Halo","ready":true,"role":"Laser","seen":0,"ship":"Prospector","squad":"Dig","status":"busy"}
  ],
  "invited": [],
  "ready": {"answers":{"u6qtjk4zsbkd":true,"uaeg5n78pc27":true,"uibuqfvu32k2":true,"ukzdbr9d9iic":true},"at":1797838076308,"by":"ukzdbr9d9iic","open":false,"until":1797838136308},
  "chat": [
    {"id":7,"from":"","handle":"","text":"Vex_Ardent started a ready check.","at":1797838076308,"kind":"sys"},
    {"id":8,"from":"uaeg5n78pc27","handle":"Test_Pilot","text":"Ready when you are.","at":1797838095905,"kind":"say"},
    {"id":9,"from":"ukzdbr9d9iic","handle":"Vex_Ardent","text":"On it.","at":1797838099308,"kind":"say"}
  ]
}
```

(two of four members and three of nine chat lines shown)

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Party id. |
| `name` | string | Up to 40 characters. |
| `code` | string | Six characters. While the party is `open`, anyone on the hub can join with it (`party.join` with `code`). Every member sees it. |
| `leader` | string | User id of the leader. |
| `iLead` | boolean | The player is the leader. |
| `objective`, `rally`, `voice` | string | Free text set by the leader (200, 60, 80 characters), may be `""`. `voice` is a note such as a channel name. |
| `open` | boolean | Friends of members can join without an invite, and the code works. |
| `created` | ms | |
| `members` | array | In joining order. Profile fields plus the fields below. |
| `invited` | array | Open invites: brief plus `at` (ms) and `by` (user id of the member who invited). |
| `ready` | object or `null` | The current or last ready check, below. |
| `chat` | array | The last 100 lines, oldest first. |

`members[]`, in addition to the profile fields:

| Field | Type | Meaning |
|---|---|---|
| `role`, `squad` | string | Up to 24 characters each, may be `""`. Set by the member (`party.me`) or the leader (`party.member`). |
| `note` | string | Up to 120 characters, set by the member. |
| `joined` | ms | |
| `leader` | boolean | This member leads. |
| `me` | boolean | This member is the player. |
| `ready` | `true` \| `false` \| `null` | Their answer in the current ready check. `null` = no answer yet, or no ready check. |

`ready`:

| Field | Type | Meaning |
|---|---|---|
| `by` | string | User id of who started it (the leader). |
| `at`, `until` | ms | Started, and when it closes (60 seconds later). |
| `open` | boolean | True while answers are still awaited. It closes when everyone answered or time is up. |
| `answers` | object | User id to `true` (ready) or `false` (not ready). The leader is entered as ready at the start. |

A finished ready check stays in the state for 10 minutes after `until`, then
`ready` becomes `null` again. During an open one:

```json
{"ready":{"answers":{"ukzdbr9d9iic":true},"at":1797838076308,"by":"ukzdbr9d9iic","open":true,"until":1797838136308}}
```

`chat[]`:

| Field | Type | Meaning |
|---|---|---|
| `id` | number | Counts up within the party. Use it to spot new lines. |
| `from` | string | User id of the sender, `""` for lines written by the hub. |
| `handle` | string | The sender's handle when the line was written, `""` for hub lines. |
| `text` | string | Up to 300 characters. |
| `at` | ms | |
| `kind` | `"say"` \| `"sys"` | `sys` = written by the hub: "X joined.", "X left.", "X was removed.", "X now leads the party.", "X started a ready check." |

A party disappears when its last member leaves, or when none of its members
has been online for 12 hours.

### partyInvites

Array, newest first:

```json
[{"at":1797838034317,"from":{"display":"Vex","handle":"Vex_Ardent","id":"ukzdbr9d9iic"},"name":"Halo run","partyId":"p2r93fq39mg6","size":3}]
```

| Field | Type | Meaning |
|---|---|---|
| `partyId` | string | Pass to `party.join` or `party.decline`. |
| `name` | string | The party's name. |
| `size` | number | Members right now. |
| `from` | brief | Who invited. |
| `at` | ms | |

### beacons

Help calls the player may see, newest first. A player sees their own beacons,
and others' according to `scope`: `hub` = everyone on the hub, `friends` = the
author's friends, `party` = the author's party, `org:<orgId>` = members of
that org. Two players never see each other's beacons when either blocked the
other.

```json
{"at":1797838100447,"by":{"display":"Tess","handle":"Test_Pilot","id":"uaeg5n78pc27"},"id":"bzntapdzguhw","kind":"medical","mine":true,"myState":"","note":"Down in the mine, one bleed.","place":"Daymar, Shubin SCD-1","replies":[{"at":1797838106308,"display":"Sable","handle":"Sable_Quill","id":"u8y9jffgvrh5","state":"coming"}],"scope":"friends","scopeName":"","until":1797839300447}
```

| Field | Type | Meaning |
|---|---|---|
| `id` | string | |
| `kind` | string | One of `medical`, `rescue`, `refuel`, `repair`, `escort`, `combat`, `transport`, `crew`, `other`. |
| `place` | string | Up to 60 characters, may be `""`. |
| `note` | string | Up to 200 characters, may be `""`. |
| `scope` | string | `hub`, `friends`, `party` or `org:<orgId>`. |
| `scopeName` | string | For an org scope: `"[MDW] Meridian Deep Works"`. Otherwise `""`. |
| `by` | brief | Who needs help. |
| `at`, `until` | ms | Lit, and when it goes out by itself. |
| `mine` | boolean | The player lit it. |
| `replies` | array | Brief plus `state` (`"coming"` or `"cant"`) and `at` (ms). Oldest first. |
| `myState` | `""` \| `"coming"` \| `"cant"` | The player's own answer. |

### lfg

Group finder posts the player may see, newest first. Visibility by `scope` as
for beacons (`hub`, `friends` or `org:<orgId>`; there is no party scope).

```json
{"accepted":0,"activity":"mining","asked":false,"asks":[{"answer":"","at":1797838127307,"display":"Kestrel","handle":"Kestrel-9","id":"uk2dhet8wfip","note":"Count me in. I can bring the Gladius."}],"at":1797838120331,"by":{"display":"Tess","handle":"Test_Pilot","id":"uaeg5n78pc27"},"id":"gbyygeydup4a","mine":true,"myAnswer":"","note":"MOLE crew is full, looking for one Prospector.","place":"Aaron Halo","scope":"hub","scopeName":"","slots":1,"title":"Quantainium run, need a scout","until":1797843520331,"voice":true}
{"accepted":1,"activity":"medical","asked":true,"asks":[],"at":1797838018307,"by":{"display":"Doc","handle":"DocHalloran","id":"uteni97g9hyw"},"id":"gbmi7iwfjgny","mine":false,"myAnswer":"yes","note":"Sit in the Medivac with me and answer beacons.","place":"Orison","scope":"hub","scopeName":"","slots":2,"title":"Rescue standby crew","until":1797852418307,"voice":false}
```

| Field | Type | Meaning |
|---|---|---|
| `id` | string | |
| `activity` | string | One of `mining`, `salvage`, `bounty`, `mercenary`, `cargo`, `trading`, `racing`, `ground`, `exploration`, `medical`, `events`, `piracy`, `roleplay`, `social`, `other`. |
| `title` | string | Up to 60 characters. |
| `note`, `place` | string | Up to 300 and 60 characters, may be `""`. |
| `slots` | number | Players wanted, 1 to 50. |
| `voice` | boolean | Voice chat expected. (A yes/no here; a party's `voice` is text.) |
| `scope`, `scopeName` | string | As for beacons. |
| `by` | brief | Who posted. |
| `at`, `until` | ms | Posted, and when it expires. |
| `mine` | boolean | The player posted it. |
| `accepted` | number | Players accepted so far. The group is full when `accepted >= slots`. |
| `asked` | boolean | The player asked to join. |
| `myAnswer` | `""` \| `"yes"` \| `"no"` | The author's answer to the player's ask. `""` = no answer yet (or not asked). |
| `asks` | array | **Only filled on the player's own posts**, `[]` otherwise. Brief plus `note`, `at` (ms) and `answer` (`""`, `"yes"`, `"no"`). Oldest first. |

### orgInvites

Array, newest first:

```json
[{"at":1797838034317,"color":"#f87171","from":{"display":"Doc","handle":"DocHalloran","id":"uteni97g9hyw"},"members":2,"name":"Lantern Court","orgId":"o5e3429xuttc","tag":"LNTN"}]
```

| Field | Type | Meaning |
|---|---|---|
| `orgId` | string | Pass to `org.inviteAnswer`. |
| `name`, `tag`, `color` | string | The org. `color` is `#rrggbb`. |
| `members` | number | Member count. |
| `from` | brief | Who invited. |
| `at` | ms | |

### notices

```json
{"items":[
  {"id":5,"at":1797838034317,"kind":"org-invite","text":"DocHalloran invited you to join [LNTN] Lantern Court.","ref":{"id":"o5e3429xuttc","type":"org"}},
  {"id":3,"at":1797838034317,"kind":"org-op","text":"New operation in [MDW] Meridian Deep Works: Aaron Halo mining night","ref":{"id":"etucdqc6aq5u","org":"oqg9txxbrx9u","type":"op"}}
 ],"read":0,"unread":5}
```

| Field | Type | Meaning |
|---|---|---|
| `items` | array | Newest first, at most 50. |
| `items[].id` | number | Counts up per player. |
| `items[].at` | ms | |
| `items[].kind` | string | Section 7. |
| `items[].text` | string | The sentence to show. |
| `items[].ref` | object, **may be missing** | What the notice is about: `{"type","id"}` plus `org` for type `op`. Section 7. |
| `unread` | number | Notices with `id` above `read`. |
| `read` | number | Highest notice id marked read (`notice.read`). |

### orgs

One entry per org the player is a member of. Everything in an entry is visible
to every member, except `applications`, `invites` and `bans`, which are `[]`
unless the player's rank has the `members` permission.

```json
{
  "id": "oqg9txxbrx9u", "name": "Meridian Deep Works", "tag": "MDW",
  "about": "We dig, we refine, we haul.\n\nMining nights twice a week, salvage on the side. New miners welcome: bring a Prospector or sit on a MOLE laser.",
  "focus": ["mining","industry","logistics"], "recruiting": "apply", "color": "#35d0c0",
  "motd": "Mining night is on: check the calendar and pick a slot.",
  "owner": "ukzdbr9d9iic", "created": 1780558018307, "memberCount": 6,
  "ranks": [
    {"id":"r1","level":100,"members":1,"name":"Leader","perms":{"announce":true,"diplomacy":true,"ledger":true,"manage":true,"members":true,"ops":true}},
    {"id":"r2","level":80,"members":2,"name":"Officer","perms":{"announce":true,"diplomacy":true,"ledger":true,"manage":false,"members":true,"ops":true}},
    {"id":"r3","level":50,"members":1,"name":"Veteran","perms":{"announce":false,"diplomacy":false,"ledger":false,"manage":false,"members":false,"ops":true}},
    {"id":"r4","level":30,"members":1,"name":"Member","perms":{"announce":false,"diplomacy":false,"ledger":false,"manage":false,"members":false,"ops":false}},
    {"id":"r5","level":10,"members":1,"name":"Recruit","perms":{"announce":false,"diplomacy":false,"ledger":false,"manage":false,"members":false,"ops":false}}
  ],
  "my": {"joined":1797838034317,"level":80,"note":"New, keen.","owner":false,"perms":{"announce":true,"diplomacy":true,"ledger":true,"manage":false,"members":true,"ops":true},"rank":"r2","rankName":"Officer","roles":["Scout","Laser operator"]},
  "members": [
    {"activity":"Mining run","bio":"Rocks, mostly. Runs the Deep Works.","display":"Vex","handle":"Vex_Ardent","id":"ukzdbr9d9iic","joined":1797838018307,"level":100,"note":"","online":true,"open":true,"owner":true,"place":"Aaron Halo","rank":"r1","rankName":"Leader","roles":["MOLE pilot","Refining"],"seen":0,"ship":"MOLE","ships":["MOLE","Prospector","Cutlass Black"],"status":"online"}
  ],
  "fleet": [
    {"count":2,"owners":["MoleRat","Vex_Ardent"],"ship":"Prospector"},
    {"count":1,"owners":["Brix"],"ship":"Aurora MR"}
  ],
  "posts": [
    {"at":1796110018307,"by":{"display":"Vex","handle":"Vex_Ardent","id":"ukzdbr9d9iic"},"id":"ne24yv3q2hrp","pin":true,"text":"Read this first.\n\n1. Mining nights are in the calendar. Answer so we can plan lasers.\n2. Refined ore goes on the ledger before it is sold.\n3. If you get stuck out there, light a beacon for the org.","title":"Welcome to the Deep Works"}
  ],
  "ops": [
    {"brief":"Meet at ARC-L1, fly out together. Two MOLEs if we have the crew. Bring food and water.","by":{"display":"Vex","handle":"Vex_Ardent","id":"ukzdbr9d9iic"},"id":"etucdqc6aq5u","kind":"Mining","maybe":1,"minutes":180,"my":null,"no":0,"place":"ARC-L1 Wide Forest Station",
     "rsvps":[{"answer":"yes","at":1797838018307,"display":"","handle":"MoleRat","id":"u6qtjk4zsbkd","role":"Laser operator"},{"answer":"maybe","at":1797838018307,"display":"Nova","handle":"Nova_Finch","id":"uibuqfvu32k2","role":"Escort"}],
     "slots":[{"count":2,"role":"MOLE pilot","taken":1},{"count":6,"role":"Laser operator","taken":1},{"count":3,"role":"Escort","taken":0},{"count":2,"role":"Hauler","taken":1}],
     "start":1797931618307,"title":"Aaron Halo mining night","yes":3}
  ],
  "applications": [
    {"at":1797838018307,"display":"Juno","handle":"Juno_Wraith","id":"u76sbr5ggs3m","note":"I mine most evenings and own a Prospector. Happy to sit on a MOLE laser too."}
  ],
  "invites": [],
  "bans": [],
  "diplomacy": [
    {"org":{"color":"#f87171","id":"o5e3429xuttc","members":2,"name":"Lantern Court","tag":"LNTN"},
     "ours":{"at":1797838018307,"by":"Vex_Ardent","note":"They pull us out when it goes wrong. Treat them well.","stance":"ally"},
     "theirs":{"at":1797838018307,"stance":"friendly"}}
  ],
  "ledger": {"balance":532000,"lines":[
    {"amount":150000,"at":1797665218307,"by":"Vex_Ardent","id":"lg5xnnqqd9b8","kind":"in","what":"Salvage contract","who":"Nova_Finch"},
    {"amount":38000,"at":1797146818307,"by":"MoleRat","id":"l9bkuddeyj6p","kind":"out","what":"Refinery fees","who":"MoleRat"}
  ]}
}
```

(one of six members, two of five fleet rows, one of two posts, one of three
operations with two of its four answers, one of two diplomacy rows and two of
three ledger lines shown)

Top level:

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Org id. |
| `name` | string | 3 to 40 characters, unique on the hub. |
| `tag` | string | 2 to 6 of `A-Z 0-9`, unique on the hub. Cannot be changed. |
| `about` | string | Up to 1000 characters, line breaks allowed. |
| `focus` | string[] | Up to three of: `mining`, `salvage`, `trading`, `cargo`, `bounty`, `mercenary`, `security`, `exploration`, `medical`, `rescue`, `racing`, `piracy`, `industry`, `logistics`, `science`, `social`, `roleplay`, `pvp`, `pve`, `events`. |
| `recruiting` | `"open"` \| `"apply"` \| `"closed"` | Open = anyone joins at once. Apply = players apply and a member with `members` decides. Closed = invite only. |
| `color` | string | `#rrggbb`, lower case. |
| `motd` | string | Up to 200 characters, members only. |
| `owner` | string | User id of the owner. |
| `created` | ms | |
| `memberCount` | number | |
| `ranks` | array | The rank ladder, highest level first. |
| `my` | object | The player's own standing. |
| `members` | array | Highest level first, then by handle. |
| `fleet` | array | Members' listed ships added up. Most common first, then by name. At most 400 rows. |
| `posts` | array | Announcements. Pinned first, then newest first. |
| `ops` | array | The operations calendar, by `start`, earliest first. Past operations stay for 30 days after they end. |
| `applications` | array | Open applications, oldest first. `[]` without the `members` permission. |
| `invites` | array | Open invites. `[]` without the `members` permission. |
| `bans` | array | `[]` without the `members` permission. |
| `diplomacy` | array | Other orgs this org has a stance on, and orgs that have one on this org. By name. |
| `ledger` | object | `balance` and `lines`. |

`ranks[]`:

| Field | Type | Meaning |
|---|---|---|
| `id` | string | `r1`, `r2`, … Stable; names can change. |
| `name` | string | Up to 24 characters, unique in the org. |
| `level` | number | 1 to 100, unique in the org. Higher outranks lower. The highest is "the top rank" and belongs to the owner. |
| `perms` | object | Always all six flags: `manage`, `members`, `announce`, `ops`, `diplomacy`, `ledger`, each `true` or `false`. |
| `members` | number | How many members hold this rank. |

`my`:

| Field | Type | Meaning |
|---|---|---|
| `rank`, `rankName`, `level` | string, string, number | The player's rank. |
| `perms` | object | The six flags as they apply to the player (the owner has all). **Use these to show or hide buttons.** |
| `owner` | boolean | The player owns the org. |
| `roles` | string[] | Up to four role labels, up to 24 characters each. |
| `note` | string | Up to 120 characters. |
| `joined` | ms | |

`members[]`: the profile fields, plus `rank` (rank id), `rankName`, `level`,
`roles` (string[]), `note`, `joined` (ms), `owner` (boolean) and `ships`
(string[]).

`fleet[]`: `ship` (name), `count` (owners) and `owners` (handles, sorted).
Ship names are free text; two spellings that differ only in upper/lower case
count as one ship.

`posts[]`: `id`, `title` (up to 80), `text` (up to 2000, line breaks allowed,
may be `""`), `pin` (boolean), `by` (brief), `at` (ms).

`ops[]`:

| Field | Type | Meaning |
|---|---|---|
| `id` | string | |
| `title` | string | Up to 80 characters. |
| `kind` | string | Free text label, up to 24 characters, may be `""`. |
| `start` | ms | |
| `minutes` | number | Planned length, 10 to 1440. |
| `place` | string | Up to 60 characters, may be `""`. |
| `brief` | string | Up to 1500 characters, line breaks allowed, may be `""`. |
| `slots` | array | `{"role","count","taken"}`: role name, seats, and seats taken by "yes" answers. May be `[]`. |
| `by` | brief | Who created it. |
| `rsvps` | array | Brief plus `answer` (`"yes"`, `"maybe"`, `"no"`), `role` (a slot's role or `""`) and `at` (ms). Oldest first. |
| `my` | object or `null` | The player's own answer: `{"answer","role"}`. `null` = not answered. |
| `yes`, `maybe`, `no` | number | Counts. |

`applications[]`: brief plus `note` (up to 300) and `at` (ms).

`invites[]`: brief of the invited player plus `at` (ms) and `by` (the
**handle** of who invited, a string).

`bans[]`: `id` (user id), `handle`, `reason` (up to 120, may be `""`), `by`
(**handle** of who banned), `at` (ms).

`diplomacy[]`:

| Field | Type | Meaning |
|---|---|---|
| `org` | object | `{"id","name","tag","color","members"}` of the other org. |
| `ours` | object or `null` | This org's stance on them: `stance`, `note` (up to 200), `at` (ms), `by` (**handle**). |
| `theirs` | object or `null` | Their stance on this org: `stance`, `at` (ms). Their note is not shown. |

`stance` is one of `ally`, `friendly`, `neutral`, `unfriendly`, `hostile`.

`ledger`: `balance` (whole number, may be negative) and `lines`, newest first,
at most 500. A line: `id`, `kind` (`"in"` or `"out"`), `amount` (whole number
above zero), `what` (up to 80), `who` (up to 40, free text), `by` (**handle**
of who entered it), `at` (ms). The ledger is a hand-kept notebook: nothing
reads the player's in-game money.

---

## 6. Operations

Sent with `POST /api/hub/do` as `{"op":"<name>","a":{…}}`. On success the
answer is `{"ok":true,"r":<returns>}`.

* Argument names are written exactly as below (`userId`, `orgId`, `partyId`,
  `rankId`, `opId`, `otherId`, `confirmTag`, `upTo`).
* "optional" arguments may be left out. For the `*.set`-style operations
  (`me.set`, `party.set`, `party.me`, `party.member`, `org.set`, `org.member`,
  `admin.set`) only the fields you send are changed.
* Argument names an operation does not have are refused (`bad-request`, "The
  request was not understood."), and so are values of the wrong kind. The
  three exceptions are listed under "Changes since the first version".
* Every account may do 40 operations in a burst, then 2 a second (code `rate`).
* Refusals that can come from **any** operation: `no-account`, `rate`,
  `bad-request` "The request was not understood." (an argument has the wrong
  type), and in `remote` mode `offline`, `auth`, `not-hub`.
* Four operations only read and answer directly in `r`: `user.find`,
  `org.search`, `org.view`, `admin.users`. All others change the state.

### 6.1 Profile

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `me.set` | `display` (≤40), `status` (`online`, `busy`, `away`, `hidden`), `activity` (≤60), `place` (≤60), `ship` (≤40), `bio` (≤300, multi-line), `open` (boolean). All optional. | `{}` | anyone |
| `me.ships` | `ships`: array of ship names (each ≤40). Replaces the list. Empty names and repeats (ignoring case) are dropped. At most 60. | `{"count":2}` | anyone |
| `me.rename` | `handle` | `{"handle":"Tess_Pilot"}` | anyone |
| `me.delete` | `confirm`: must be `true` | `{}` | anyone |

Refusals:

| Operation | Code | Message |
|---|---|---|
| `me.set` | `bad-request` | Status is one of: online, busy, away, hidden. |
| `me.ships` | `limit` | You can list up to 60 ships. |
| `me.rename` | `bad-request` | A handle is 3 to 24 letters, numbers, - or _ (no spaces). |
| `me.rename` | `conflict` | That handle is taken on this hub. Try another one. |
| `me.delete` | `bad-request` | Deleting the account needs a clear yes. |

`me.delete` removes the account and everything that hangs on it: friendships,
requests, blocks, party membership, invites, beacons, group posts, org
memberships. An org the player owns goes to its highest-ranked other member
(longest-standing first); an org with nobody else is deleted. Afterwards
`conn.state` is `needs-account`.

Captured:

```json
{"op":"me.set","a":{"display":"Tess","status":"busy","activity":"Mining run","place":"Aaron Halo","ship":"Prospector","bio":"Just trying the demo.","open":true}}
{"ok":true,"r":{}}

{"op":"me.ships","a":{"ships":["Prospector","Cutlass Black","prospector"]}}
{"ok":true,"r":{"count":2}}
```

### 6.2 People, friends, blocking

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `user.find` | `q`: at least 2 characters (≤24 used) | `{"users":[…]}` | anyone |
| `friend.add` | `handle` **or** `id` | `{"requested":true}`, or `{"friends":true}` when they had already asked you | anyone |
| `friend.answer` | `id` (who asked), `accept` (boolean) | `{"friends":true}` on accept, `{}` on decline | the player who was asked |
| `friend.remove` | `id` | `{}` | anyone |
| `block.set` | `id`, `on` (boolean) | `{}` | anyone |

`user.find` matches the start of a handle or display name, ignoring case. At
most 20 results, by handle. The player themself and anyone blocked either way
are left out.

```json
{"op":"user.find","a":{"q":"ju"}}
{"ok":true,"r":{"users":[{"asked":false,"asksMe":false,"display":"Juno","friend":false,"handle":"Juno_Wraith","id":"u76sbr5ggs3m"}]}}
```

`friend` = already friends, `asked` = you sent them a request, `asksMe` = they
sent you one.

`friend.remove` ends a friendship, or takes back a request the player sent.
Declining and removing are silent: the other player gets no notice.

`block.set` with `on:true` also ends the friendship, drops friend requests in
both directions and party invites between the two. After that the two cannot
find each other with `user.find`, cannot send friend requests or party invites
to each other, and do not see each other's beacons or group posts. `on:false`
unblocks (the friendship does not come back by itself). The blocked player is
not told. Where two such players are in the same party or org they still see
each other in the member list.

Refusals:

| Operation | Code | Message |
|---|---|---|
| `user.find` | `bad-request` | Type at least two letters. |
| `friend.add` | `bad-request` | That is you. |
| `friend.add` | `not-allowed` | You have blocked this player. Unblock them first. |
| `friend.add` | `not-found` | No player with that handle is on this hub. *(also when they blocked you)* |
| `friend.add` | `conflict` | You are already friends. |
| `friend.add` | `conflict` | You already asked. Waiting for their answer. |
| `friend.add` | `limit` | You have too many open friend requests. Cancel some first. |
| `friend.add` | `limit` | They have too many open requests right now. |
| `friend.add`, `friend.answer` | `limit` | Your friends list is full. / Their friends list is full. |
| `friend.answer` | `not-found` | That friend request is gone. |
| `friend.remove` | `not-found` | They are not on your friends list. |
| `block.set` | `not-found` | That player is not on this hub. |
| `block.set` | `limit` | Your block list is full. |

### 6.3 Party

A player is in at most one party. "Leader" = the party's leader.

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `party.create` | `name` (≤40, optional; default "<handle>'s party") | `{"partyId":"…"}` | anyone not in a party |
| `party.invite` | `id` (user id) | `{"partyId":"…"}` | any member; a player without a party gets one made for them and leads it |
| `party.join` | `partyId` **or** `code` | `{"partyId":"…"}` | see below |
| `party.decline` | `partyId` | `{}` | the invited player (never refuses) |
| `party.leave` | none | `{}` | any member |
| `party.kick` | `id` | `{}` | leader. Removes a member, or takes back an open invite. |
| `party.lead` | `id` | `{}` | leader. Hands the lead to another member. |
| `party.set` | `name` (≤40), `objective` (≤200), `rally` (≤60), `voice` (≤80), `open` (boolean). All optional. | `{}` | leader |
| `party.me` | `role` (≤24), `squad` (≤24), `note` (≤120). All optional. | `{}` | any member, about themself |
| `party.member` | `id`, `role` (≤24), `squad` (≤24) | `{}` | leader, about any member |
| `party.ready` | `start`: `true` | `{"until":1797838136308}` | leader. Starts a 60-second ready check. |
| `party.ready` | `answer`: `true` or `false` | `{}` | any member, while the check is open. May be sent again to change the answer. |
| `party.say` | `text` (≤300) | `{"id":8}` (the chat line's id) | any member |

Who may be invited (`party.invite`): a friend, someone who shares an org with
the inviter, or anyone whose profile has `open` set. Never someone blocked
either way.

Who may join (`party.join`):

* with `partyId`: a player holding an invite; or, when the party is `open`, a
  friend of any member.
* with `code`: anyone on the hub, when the party is `open`. Upper or lower
  case both work.

When the leader leaves, the member who has been in the party longest takes
over. Leaving also removes the player's beacons with scope `party`.

Refusals:

| Operation | Code | Message |
|---|---|---|
| `party.create` | `conflict` | You are already in a party. Leave it first. |
| `party.invite` | `not-found` | That player is not on this hub. |
| `party.invite` | `bad-request` | That is you. |
| `party.invite` | `not-allowed` | That player cannot be invited. *(blocked, either way)* |
| `party.invite` | `conflict` | Kestrel-9 is already in the party. |
| `party.invite` | `conflict` | Kestrel-9 already has an invite. |
| `party.invite` | `not-allowed` | Kestrel-9 only takes invites from friends and org-mates. |
| `party.invite` | `limit` | Too many open invites. Wait for some answers first. |
| `party.invite` | `limit` | The party is full. |
| `party.join` | `not-found` | That party is gone. |
| `party.join` | `not-allowed` | You need an invite to join that party. |
| `party.join` | `not-found` | No open party has that code. |
| `party.join` | `conflict` | Leave your current party first. |
| `party.join` | `limit` | That party is full. |
| `party.leave`, `party.me`, `party.say`, `party.ready`, leader operations | `not-found` | You are not in a party. |
| `party.kick`, `party.lead`, `party.set`, `party.member`, `party.ready` (start) | `not-allowed` | Only the party leader can do that. |
| `party.kick` | `bad-request` | To go yourself, leave the party. |
| `party.kick`, `party.lead`, `party.member` | `not-found` | That player is not in the party. |
| `party.ready` | `bad-request` | Say whether you are ready. *(neither `start` nor `answer` sent)* |
| `party.ready` (answer) | `not-found` | There is no ready check right now. |
| `party.say` | `bad-request` | There is nothing to send. |

Captured:

```json
{"op":"party.join","a":{"partyId":"p2r93fq39mg6"}}
{"ok":true,"r":{"partyId":"p2r93fq39mg6"}}

{"op":"party.me","a":{"role":"Laser","squad":"Dig","note":"First time on a MOLE"}}
{"ok":true,"r":{}}

{"op":"party.say","a":{"text":"Ready when you are."}}
{"ok":true,"r":{"id":8}}

{"op":"party.set","a":{"objective":"Mine"}}
{"code":"not-allowed","error":"Only the party leader can do that.","ok":false}
```

### 6.4 Beacons

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `beacon.post` | `kind` (see 5, beacons), `scope` (`hub`, `friends`, `party`, `org:<orgId>`), `place` (≤60, optional), `note` (≤200, optional), `minutes` (optional; default 30; values outside 5 to 180 are pulled into that range) | `{"id":"…","until":1797839300447}` | anyone; at most 3 beacons at a time |
| `beacon.respond` | `id`, `state`: `coming`, `cant` or `none` (takes the answer back) | `{}` | anyone who can see the beacon, except its author |
| `beacon.close` | `id` | `{}` | the author, or the hub admin |

Refusals:

| Operation | Code | Message |
|---|---|---|
| `beacon.post` | `bad-request` | Choose what kind of help you need. |
| `beacon.post` | `bad-request` | Choose who should see this. |
| `beacon.post` | `not-allowed` | You are not in that org. |
| `beacon.post` | `not-allowed` | You are not in a party. |
| `beacon.post` | `limit` | You already have three beacons out. Close one first. |
| `beacon.respond`, `beacon.close` | `not-found` | That beacon is gone. |
| `beacon.respond` | `bad-request` | That is your own beacon. |
| `beacon.respond` | `bad-request` | Answer with coming, cant or none. |
| `beacon.respond` | `limit` | Enough people have answered this beacon already. |
| `beacon.close` | `not-allowed` | Only the player who lit the beacon can close it. |

A beacon goes out by itself at `until`. A `party` beacon goes when its author
leaves the party, an org beacon when its author leaves the org.

Captured:

```json
{"op":"beacon.post","a":{"kind":"medical","place":"Daymar, Shubin SCD-1","note":"Down in the mine, one bleed.","scope":"friends","minutes":20}}
{"ok":true,"r":{"id":"bzntapdzguhw","until":1797839300447}}

{"op":"beacon.respond","a":{"id":"bjzgbkafpcpw","state":"coming"}}
{"ok":true,"r":{}}
```

### 6.5 Group finder

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `lfg.post` | `activity` (see 5, lfg), `title` (≤60), `slots` (1 to 50), `scope` (`hub`, `friends`, `org:<orgId>`), `note` (≤300, optional), `place` (≤60, optional), `voice` (boolean, optional), `minutes` (optional; default 120; pulled into 15 to 720) | `{"id":"…","until":1797843520331}` | anyone; at most 2 posts at a time |
| `lfg.ask` | `id`, `note` (≤200, optional) | `{}` | anyone who can see the post, except its author |
| `lfg.answer` | `id`, `userId` (who asked), `accept` (boolean) | `{"partyId":"…"}` on accept, `{}` on decline | the author |
| `lfg.close` | `id` | `{}` | the author, or the hub admin |

Accepting someone puts a party invite in front of them: the author's party is
used, or a new party named after the post is made with the author as leader.
The accepted player then joins with `party.join` like after any invite.

Refusals:

| Operation | Code | Message |
|---|---|---|
| `lfg.post` | `bad-request` | Choose what the group will be doing. |
| `lfg.post` | `bad-request` | Give the post a short title. |
| `lfg.post` | `bad-request` | Say how many players you are looking for (1 to 50). |
| `lfg.post` | `bad-request` | Choose who should see this. |
| `lfg.post` | `not-allowed` | You are not in that org. |
| `lfg.post` | `limit` | You already have two posts up. Close one first. |
| `lfg.ask`, `lfg.answer`, `lfg.close` | `not-found` | That post is gone. |
| `lfg.ask` | `bad-request` | That is your own post. |
| `lfg.ask` | `conflict` | You already asked to join. |
| `lfg.ask` | `limit` | That group is full. |
| `lfg.ask` | `limit` | Too many players have asked already. |
| `lfg.answer` | `not-allowed` | Only the player who posted this can answer. |
| `lfg.answer` | `not-found` | That request is gone. |
| `lfg.answer` | `conflict` | You already answered that request. |
| `lfg.answer` | `limit` | Your group is already full. |
| `lfg.answer` | `not-allowed` | That player cannot be invited. *(blocked, either way)* |
| `lfg.answer` | `limit` | Too many open invites. Wait for some answers first. / The party is full. |
| `lfg.close` | `not-allowed` | Only the player who posted this can close it. |

Captured:

```json
{"op":"lfg.post","a":{"activity":"mining","title":"Quantainium run, need a scout","note":"MOLE crew is full, looking for one Prospector.","place":"Aaron Halo","slots":1,"voice":true,"scope":"hub","minutes":90}}
{"ok":true,"r":{"id":"gbyygeydup4a","until":1797843520331}}

{"op":"lfg.answer","a":{"id":"gbyygeydup4a","userId":"uk2dhet8wfip","accept":true}}
{"ok":true,"r":{"partyId":"p2r93fq39mg6"}}
```

### 6.6 Notices

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `notice.read` | `upTo` (a notice id, optional). Marks every notice up to that id as read. Left out or 0 = all. | `{}` | anyone |
| `notice.clear` | none. Empties the list. | `{}` | anyone |

Neither refuses.

### 6.7 Hub administration

Only for the player who runs the hub (`state.hub.admin` is true): on a
built-in hub the PC's own player, on a `-hub` server the player named in its
settings, in the demo the player. Everyone else gets `not-allowed` "Only the
player who runs this hub can do that."

| Operation | Arguments | Returns |
|---|---|---|
| `admin.set` | `name` (≤40), `motd` (≤200), `registration` (`open` or `closed`). All optional. | `{}` |
| `admin.code` | `regenerate` (boolean, optional) | `{"code":"YF7ZDBKC"}` |
| `admin.users` | none | `{"users":[…]}` |
| `admin.remove` | `id` (user id) | `{}` |

`admin.code` returns the join code. With `regenerate:true` it makes a new one
first: the old code stops working for new accounts, players already on the hub
are not affected.

`admin.users` lists every account, by handle:

```json
{"admin":false,"created":1790062018307,"display":"","handle":"Brix","id":"u4x8tj29xdvf","online":false,"orgs":0,"seen":1797744418307}
{"admin":true,"created":1797838034317,"display":"Tess","handle":"Test_Pilot","id":"uaeg5n78pc27","online":true,"orgs":3,"seen":0}
```

`orgs` is a count. `online` here is the real connection state, also for
players who set themselves to hidden.

`admin.remove` deletes that account with everything on it, like `me.delete`.
The removed player's helper then shows `conn.state` `refused`. They can make a
new account if they still have a working join code and registration is open,
so regenerate the code (or close registration) to keep someone out.

The admin can also close any beacon (`beacon.close`) or group post
(`lfg.close`).

Refusals:

| Operation | Code | Message |
|---|---|---|
| all four | `not-allowed` | Only the player who runs this hub can do that. |
| `admin.set` | `bad-request` | Registration is open or closed. |
| `admin.remove` | `not-found` | That player is not on this hub. |
| `admin.remove` | `bad-request` | You cannot remove yourself here. Delete your own account instead. |

### 6.8 Orgs

A player can be in up to three orgs. Rules that hold everywhere:

* Every org has exactly one owner. The owner holds the top rank (the one with
  the highest `level`) and has every permission. Nobody else can hold the top
  rank.
* A rank carries six permission flags. `orgs[].my.perms` tells you what the
  player may do.
* A member can only act on members ranked **below** them, and only hand out
  ranks below their own.
* Nobody can give a rank a permission they do not hold themselves.
* New members start in the lowest rank.

What each permission allows:

| Permission | Operations | Also |
|---|---|---|
| `manage` | `org.set`, `org.ranks` | |
| `members` | `org.application` (accept, decline), `org.invite`, `org.uninvite`, `org.kick`, `org.ban`, `org.rank`, `org.member` for others | Sees `applications`, `invites`, `bans`. Gets the notices about applications and new members. |
| `announce` | `org.post`, `org.unpost` | |
| `ops` | `org.op`, `org.opRemove` | |
| `diplomacy` | `org.stance` | Gets the notices about other orgs' stances. |
| `ledger` | `org.ledger`, `org.ledgerRemove` | |
| owner only | `org.transfer`, `org.disband` | |
| any member | `org.leave`, `org.rsvp`, `org.member` for themself | Reads everything else in the org entry, including the ledger. |
| anyone on the hub | `org.create`, `org.search`, `org.view`, `org.apply`, `org.application` (withdraw), `org.inviteAnswer` | |

A new org starts with these ranks:

| Id | Name | Level | Permissions |
|---|---|---|---|
| `r1` | Leader | 100 | all |
| `r2` | Officer | 80 | `members`, `announce`, `ops`, `diplomacy`, `ledger` |
| `r3` | Veteran | 50 | `ops` |
| `r4` | Member | 30 | none |
| `r5` | Recruit | 10 | none |

Refusals shared by the operations that take an `orgId` of an org the player
must be in:

| Code | Message |
|---|---|
| `not-found` | That org is gone. |
| `not-allowed` | You are not a member of that org. |
| `not-allowed` | Your rank in Meridian Deep Works does not allow that. *(the permission is missing)* |

and by the operations that act on another member (`org.kick`, `org.ban`,
`org.rank`, `org.member` for others):

| Code | Message |
|---|---|
| `not-found` | That player is not a member. |
| `bad-request` | You cannot do that to yourself. |
| `not-allowed` | You can only do that to members ranked below you. |

#### Create, edit, find

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `org.create` | `name` (3 to 40), `tag` (2 to 6 letters or digits; stored in upper case), `about` (≤1000, multi-line, optional), `focus` (array, up to 3 from the list in 5, optional), `recruiting` (`open`, `apply`, `closed`; default `apply`), `color` (`#rrggbb`; default `#35d0c0`) | `{"orgId":"…"}` | anyone in fewer than three orgs. They become the owner. |
| `org.set` | `orgId`, then any of `name`, `about`, `recruiting`, `color`, `motd` (≤200), `focus` | `{}` | `manage` |
| `org.ranks` | `orgId`, `ranks`: the **whole** new ladder, see below | `{}` | `manage` |
| `org.search` | `q` (optional, ≤40), `focus` (optional, one focus word), `recruiting` (optional) | `{"orgs":[card…],"total":3}` | anyone |
| `org.view` | `orgId` | `{"org":card}` | anyone |

The tag cannot be changed after creation.

`org.search` looks for `q` anywhere in name, tag or about text, ignoring
case. Results: most members first, then by name, at most 50. `total` is the
number of matches before that cut. An **org card** is what anyone on the hub
may see of an org:

```json
{"about":"Contract security and escort. Paid work only.","applied":false,"color":"#a78bfa","created":1792654018307,"focus":["mercenary","pvp","security"],"id":"otymp5m73wj8","invited":false,"members":2,"mine":false,"name":"Black Kite Company","owner":"Rook_Marlow","recruiting":"apply","tag":"BKC"}
```

| Field | Type | Meaning |
|---|---|---|
| `id`, `name`, `tag`, `about`, `focus`, `recruiting`, `color`, `created` | | As in the org entry. |
| `members` | number | Member count. |
| `owner` | string | The owner's **handle**. Missing if the owner's account is gone. |
| `mine` | boolean | The player is a member. |
| `applied` | boolean | The player has an open application. |
| `invited` | boolean | The player holds an invite. |

`org.view` returns the same card with two more fields: `ranks` (the rank
names, highest first) and `upcomingOps` (operations that have not ended yet):

```json
{"ok":true,"r":{"org":{"about":"Contract security and escort. Paid work only.","applied":false,"color":"#a78bfa","created":1792654018307,"focus":["mercenary","pvp","security"],"id":"otymp5m73wj8","invited":false,"members":2,"mine":false,"name":"Black Kite Company","owner":"Rook_Marlow","ranks":["Leader","Officer","Veteran","Member","Recruit"],"recruiting":"apply","tag":"BKC","upcomingOps":0}}}
```

`org.ranks` replaces the ladder in one go. Send every rank you want to keep:

```json
{"op":"org.ranks","a":{"orgId":"ohc6tsciw6f6","ranks":[
  {"id":"r1","name":"Captain","level":100},
  {"id":"r2","name":"Officer","level":80,"perms":{"members":true,"announce":true,"ops":true}},
  {"name":"Quartermaster","level":60,"perms":{"ledger":true}},
  {"id":"r4","name":"Member","level":30},
  {"id":"r5","name":"Recruit","level":10}]}}
{"ok":true,"r":{}}
```

* A rank with a known `id` is kept and updated. A rank without an `id` is new
  and gets the next free id (here `r6`). A rank you leave out is removed (here
  `r3`); it must have no members.
* Each rank: `name` (≤24, unique in the org ignoring case), `level` (1 to 100,
  unique), `perms` (object; flags left out are false).
* 2 to 12 ranks. The top rank must be in the list, must stay the highest
  level, and always has every permission whatever you send.
* Only the owner may rename or re-level the top rank. A non-owner with
  `manage` may only change, add or remove ranks below their own level, may not
  lift one to their own level or above, and may not switch on a permission
  they lack.

Refusals:

| Operation | Code | Message |
|---|---|---|
| `org.create`, `org.set` | `bad-request` | An org name is 3 to 40 characters. |
| `org.create` | `bad-request` | A tag is 2 to 6 letters or numbers, such as MDW. |
| `org.create`, `org.set` | `bad-request` | “cooking” is not one of the focus choices. |
| `org.create`, `org.set` | `bad-request` | Pick up to three things the org focuses on. |
| `org.create`, `org.set` | `bad-request` | Recruiting is open, apply or closed. |
| `org.create`, `org.set` | `bad-request` | The colour should look like #35d0c0. |
| `org.create` | `limit` | A player can be in three orgs at most. Leave one first. |
| `org.create` | `limit` | This hub cannot hold more orgs. |
| `org.create`, `org.set` | `conflict` | Another org on this hub already has that name. |
| `org.create` | `conflict` | Another org on this hub already uses that tag. |
| `org.view` | `not-found` | That org is gone. |
| `org.ranks` | `bad-request` | An org has between 2 and 12 ranks. |
| `org.ranks` | `bad-request` | Every rank needs a name. |
| `org.ranks` | `bad-request` | Two ranks cannot share the name “Officer”. |
| `org.ranks` | `bad-request` | A rank's level is a number from 1 to 100. |
| `org.ranks` | `bad-request` | Two ranks cannot share the same level. |
| `org.ranks` | `bad-request` | The same rank is listed twice. |
| `org.ranks` | `bad-request` | The top rank must stay above all others. |
| `org.ranks` | `not-allowed` | The top rank cannot be removed. |
| `org.ranks` | `not-allowed` | Only the owner can change the top rank. |
| `org.ranks` | `not-allowed` | You can only change ranks below your own. |
| `org.ranks` | `not-allowed` | You cannot raise a rank to your own level or above. |
| `org.ranks` | `not-allowed` | You cannot hand out a permission you do not hold yourself. |
| `org.ranks` | `not-allowed` | New ranks must sit below your own. |
| `org.ranks` | `not-allowed` | You can only remove ranks below your own. |
| `org.ranks` | `conflict` | Move the members of “Veteran” to another rank before removing it. |

#### Joining and leaving

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `org.apply` | `orgId`, `note` (≤300, optional) | `{"joined":true}` when the org is `open` or the player holds an invite; `{"applied":true}` when it takes applications | anyone not yet a member. Sending it again updates the note. |
| `org.application` | `orgId`, `userId`, `accept` (boolean) | `{}` | `members` |
| `org.application` | `orgId`, `withdraw`: `true` | `{}` | the applicant, to take their own application back |
| `org.invite` | `orgId`, and `handle` **or** `userId` | `{"invited":true}`, or `{"joined":true}` when that player had already applied | `members` |
| `org.uninvite` | `orgId`, `userId` | `{}` | `members` |
| `org.inviteAnswer` | `orgId`, `accept` (boolean) | `{"joined":true}` on accept, `{}` on decline | the invited player |
| `org.leave` | `orgId` | `{}`, or `{"disbanded":true}` when the owner was the last member | any member. An owner with other members must hand over or disband first. |
| `org.kick` | `orgId`, `userId` | `{}` | `members`, on a member ranked below |
| `org.ban` | `orgId`, `userId`, `on` (boolean), `reason` (≤120, optional) | `{}` | `members` |
| `org.rank` | `orgId`, `userId`, `rankId` | `{}` | `members`, on a member ranked below, to a rank below the caller's own |
| `org.transfer` | `orgId`, `userId` | `{}` | owner. The new owner gets the top rank, the old owner drops to the second-highest rank. |
| `org.disband` | `orgId`, `confirmTag` (the org's tag, typed by the player; case does not matter) | `{}` | owner |
| `org.member` | `orgId`, `userId` (optional), `roles` (array, up to 4, each ≤24), `note` (≤120) | `{}` | any member about themself (leave `userId` out); `members` about a member ranked below |

`org.ban` with `on:true` works on any player of the hub, member or not. A
member is removed (they must rank below the caller); an open application or
invite is dropped; a banned player cannot apply and cannot be invited.
`on:false` lifts the ban.

Refusals (besides the shared ones above):

| Operation | Code | Message |
|---|---|---|
| `org.apply`, `org.inviteAnswer` | `not-found` | That org is gone. |
| `org.apply`, `org.inviteAnswer` | `conflict` | You are already a member. |
| `org.apply` | `not-allowed` | This org is not taking your application. *(banned)* |
| `org.apply` | `not-allowed` | This org is not recruiting. Ask a member for an invite. |
| `org.apply`, `org.inviteAnswer`, `org.invite` | `limit` | A player can be in three orgs at most. Leave one first. |
| `org.apply`, `org.inviteAnswer`, `org.invite`, `org.application` | `limit` | That org is full. |
| `org.apply` | `limit` | This org has too many open applications right now. |
| `org.application` | `not-found` | That application is gone. |
| `org.application` | `limit` | Juno_Wraith is already in three orgs and has to leave one first. |
| `org.invite` | `not-found` | No player with that handle is on this hub. *(also when blocked either way)* |
| `org.invite` | `conflict` | Rook_Marlow is already a member. |
| `org.invite` | `not-allowed` | Rook_Marlow is banned from this org. Lift the ban first. |
| `org.invite` | `conflict` | Rook_Marlow already has an invite. |
| `org.invite` | `limit` | Too many open invites. Wait for some answers first. |
| `org.uninvite`, `org.inviteAnswer` | `not-found` | That invite is gone. |
| `org.leave` | `not-allowed` | You own this org. Hand it to another member first, or disband it. |
| `org.ban` | `not-found` | That player is not banned. *(lifting)* |
| `org.ban` | `not-found` | That player is not on this hub. |
| `org.ban` | `bad-request` | You cannot do that to yourself. |
| `org.ban` | `limit` | The ban list is full. Lift an old ban first. |
| `org.rank` | `not-found` | That rank does not exist. |
| `org.rank` | `not-allowed` | You can only hand out ranks below your own. |
| `org.transfer` | `not-allowed` | Only the owner can hand the org over. |
| `org.transfer` | `not-found` | That player is not a member. |
| `org.disband` | `not-allowed` | Only the owner can disband the org. |
| `org.disband` | `bad-request` | Type the org's tag (MDW) to confirm. |
| `org.member` | `bad-request` | Pick up to four roles. |

Captured:

```json
{"op":"org.application","a":{"orgId":"oqg9txxbrx9u","userId":"u76sbr5ggs3m","accept":true}}
{"ok":true,"r":{}}

{"op":"org.rank","a":{"orgId":"oqg9txxbrx9u","userId":"u76sbr5ggs3m","rankId":"r2"}}
{"code":"not-allowed","error":"You can only hand out ranks below your own.","ok":false}

{"op":"org.set","a":{"orgId":"oqg9txxbrx9u","motd":"Hello"}}
{"code":"not-allowed","error":"Your rank in Meridian Deep Works does not allow that.","ok":false}
```

#### Announcements

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `org.post` | `orgId`, `title` (≤80), `text` (≤2000, multi-line, optional), `pin` (boolean, optional), `id` (optional: edit that announcement) | `{"id":"…"}` | `announce` |
| `org.unpost` | `orgId`, `id` | `{}` | `announce` |

An edit replaces title, text and pin together: send all three again. An org
keeps 100 announcements; the oldest unpinned one makes room for a new one.

| Operation | Code | Message |
|---|---|---|
| `org.post` | `bad-request` | Give the announcement a title. |
| `org.post`, `org.unpost` | `not-found` | That announcement is gone. |

#### Operations calendar

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `org.op` | `orgId`, `op`: `{title, start, kind, minutes, place, brief, slots, id}` | `{"id":"…"}` | `ops` |
| `org.opRemove` | `orgId`, `id` | `{}` | `ops` |
| `org.rsvp` | `orgId`, `opId`, `answer` (`yes`, `maybe`, `no`, or `none` to take it back), `role` (optional: one of the operation's slot roles) | `{}` | any member |

Inside `op`:

| Field | Meaning |
|---|---|
| `title` | Needed. Up to 80 characters. |
| `start` | Needed. Milliseconds. Not more than a year back or two years ahead. |
| `minutes` | Optional, default 120. 10 to 1440. |
| `kind` | Optional free label, up to 24 characters ("Mining", "Meeting"). |
| `place` | Optional, up to 60 characters. |
| `brief` | Optional, up to 1500 characters, multi-line. |
| `slots` | Optional array of `{"role":"Scout","count":2}`. Up to 12 roles, role names up to 24 characters and all different (ignoring case), `count` 1 to 100. |
| `id` | Optional: edit that operation. An edit replaces every field: send them all again. Answers stay; an answer for a role that no longer exists keeps its yes/maybe but loses the role. |

`org.rsvp`: a `role` is only kept with `yes` and `maybe`. A "yes" for a role
whose seats are all taken is refused. Answering again replaces the earlier
answer.

| Operation | Code | Message |
|---|---|---|
| `org.op` | `bad-request` | Give the operation a title. |
| `org.op` | `bad-request` | Pick a start time within the next two years. |
| `org.op` | `bad-request` | An operation lasts between 10 minutes and 24 hours. |
| `org.op` | `bad-request` | An operation can have up to 12 kinds of slots. |
| `org.op` | `bad-request` | The slot “Scout” is listed twice. |
| `org.op` | `limit` | The calendar is full. Remove old operations first. |
| `org.op`, `org.opRemove`, `org.rsvp` | `not-found` | That operation is gone. |
| `org.rsvp` | `bad-request` | Answer with yes, maybe, no or none. |
| `org.rsvp` | `bad-request` | That slot does not exist in this operation. |
| `org.rsvp` | `limit` | That slot is full. Pick another one or answer maybe. |

Captured:

```json
{"op":"org.op","a":{"orgId":"oqg9txxbrx9u","op":{"title":"Friday scouting","kind":"Mining","start":1798010956372,"minutes":90,"place":"Aaron Halo","brief":"Two Prospectors scan ahead of the MOLE.","slots":[{"role":"Scout","count":2}]}}}
{"ok":true,"r":{"id":"euq3wg32arrf"}}

{"op":"org.rsvp","a":{"orgId":"oqg9txxbrx9u","opId":"etucdqc6aq5u","answer":"yes","role":"Laser operator"}}
{"ok":true,"r":{}}
```

#### Diplomacy

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `org.stance` | `orgId`, `otherId` (the other org's id), `stance` (`ally`, `friendly`, `neutral`, `unfriendly`, `hostile`, or `none` to remove), `note` (≤200, optional) | `{}` | `diplomacy` |

| Code | Message |
|---|---|
| `not-found` | That org is not on this hub. |
| `bad-request` | A stance is ally, friendly, neutral, unfriendly, hostile or none. |
| `limit` | The diplomacy list is full. |

A stance is one-sided: each org sets its own. The other org sees the stance
(not the note) in its `diplomacy` list.

#### Ledger

| Operation | Arguments | Returns | Who |
|---|---|---|---|
| `org.ledger` | `orgId`, `entry`: `{kind, amount, what, who}` | `{"balance":520000,"id":"l2ntua72nequ"}` | `ledger` |
| `org.ledgerRemove` | `orgId`, `id` | `{"balance":532000}` | `ledger` |

Inside `entry`: `kind` is `in` or `out`; `amount` is a whole number from 1 to
1,000,000,000,000; `what` (≤80) and `who` (≤40) are optional free text. An org
keeps the newest 500 lines; older ones are folded into the balance.

| Operation | Code | Message |
|---|---|---|
| `org.ledger` | `bad-request` | A ledger line is money in or money out. |
| `org.ledger` | `bad-request` | The amount should be a whole number above zero. |
| `org.ledgerRemove` | `not-found` | That ledger line is gone. |

---

## 7. Notices

Notices are written by the hub when something happens that concerns the
player. They arrive in `state.notices.items` (and trigger a `data` event like
any other change). `ref` says what to open when the notice is tapped; it can
be missing.

| `kind` | Text | `ref` | Sent to |
|---|---|---|---|
| `friend-request` | Nova_Finch wants to be your friend. | `{"type":"friend","id":<their user id>}` | the player asked |
| `friend` | Juno_Wraith accepted your friend request. | `{"type":"friend","id":<their user id>}` | the player who asked |
| `party-invite` | Vex_Ardent invited you to “Halo run”. | `{"type":"party","id":<party id>}` | the invited player |
| `party` | You were removed from “Halo run”. | none | the removed player |
| `party` | You now lead “Halo run”. | `{"type":"party","id":<party id>}` | the new leader (hand-over by `party.lead` only) |
| `beacon` | Test_Pilot needs medical help at Daymar, Shubin SCD-1. | `{"type":"beacon","id":<beacon id>}` | the audience of a `friends`, `party` or org beacon (not for scope `hub`) |
| `beacon` | Sable_Quill is on the way to your beacon. | `{"type":"beacon","id":<beacon id>}` | the beacon's author |
| `lfg-ask` | Kestrel-9 wants to join “Quantainium run, need a scout”. | `{"type":"lfg","id":<post id>}` | the post's author |
| `lfg-answer` | DocHalloran accepted you for “Rescue standby crew”. You are invited to the party. | `{"type":"party","id":<party id>}` | the player who asked |
| `lfg-answer` | DocHalloran has no room for you in “Rescue standby crew”. | `{"type":"lfg","id":<post id>}` | the player who asked |
| `org-application` | Juno_Wraith applied to join [MDW] Meridian Deep Works. | `{"type":"org","id":<org id>}` | members with `members` |
| `org` | Rook_Marlow joined [TFC] Test Flight Club. | `{"type":"org","id":<org id>}` | members with `members` (when someone joins an open org or accepts an invite) |
| `org` | You were accepted into [MDW] Meridian Deep Works. | `{"type":"org","id":<org id>}` | the applicant |
| `org` | Your application to [MDW] Meridian Deep Works was declined. | `{"type":"org","id":<org id>}` | the applicant |
| `org` | You were removed from [MDW] Meridian Deep Works. | none | the kicked or banned member |
| `org` | Your rank in [MDW] Meridian Deep Works is now Member. | `{"type":"org","id":<org id>}` | the member |
| `org` | You now own [MDW] Meridian Deep Works. | `{"type":"org","id":<org id>}` | the new owner |
| `org` | [MDW] Meridian Deep Works was disbanded. | none | every member except the owner |
| `org-invite` | DocHalloran invited you to join [LNTN] Lantern Court. | `{"type":"org","id":<org id>}` | the invited player |
| `org-post` | New announcement in [MDW] Meridian Deep Works: Scout wanted for Friday | `{"type":"org","id":<org id>}` | every other member |
| `org-op` | New operation in [MDW] Meridian Deep Works: Friday scouting | `{"type":"op","id":<operation id>,"org":<org id>}` | every other member |
| `org-op` | “Friday scouting” in [MDW] Meridian Deep Works was moved to a new time. | `{"type":"op","id":<operation id>,"org":<org id>}` | members who answered yes or maybe |
| `org-op` | “Friday scouting” in [MDW] Meridian Deep Works was cancelled. | `{"type":"org","id":<org id>}` | members who answered yes or maybe, when an operation that is not over is removed |
| `org-diplomacy` | [BKC] Black Kite Company now lists your org [MDW] Meridian Deep Works as unfriendly. | `{"type":"org","id":<your org's id>}` | members of the other org with `diplomacy` |

Beacon wording by `kind`: medical "medical help", rescue "a pickup", refuel
"fuel", repair "repairs", escort "an escort", combat "combat support",
transport "a lift", crew "crew", other "help". Without a place the sentence
is "Test_Pilot needs medical help."

`ref.type` values: `friend`, `party`, `beacon`, `lfg`, `org`, `op`. The thing a
`ref` points at may be gone by the time the player taps it.

The demo adds one more `party` notice: "Vex_Ardent is busy in another party
right now." (no `ref`).

---

## 8. Errors

Shape (section 2): `{"ok":false,"error":"<sentence>","code":"<code>"}`, plus
`"wait":<seconds>` with code `rate`. HTTP status 200.

| Code | Meaning | What the app should do |
|---|---|---|
| `bad-request` | An argument is missing or not valid. | Show the sentence next to the form. |
| `not-allowed` | The player may not do this (rank, leader only, blocked, demo…). | Show the sentence. |
| `not-found` | The thing is gone, or was never visible to the player. | Show the sentence and refresh. |
| `limit` | A limit was reached (section 9). | Show the sentence. |
| `conflict` | Already done, already taken, or clashes with the current state. | Show the sentence. |
| `rate` | Too many requests. `wait` says how many seconds to hold off. | Show the sentence, keep the button off for `wait` seconds. |
| `no-account` | No account on this hub yet. | Show the "choose a handle" step. |
| `needs-handle` | `/api/hub/join` needs a handle. | Ask for one, call again. |
| `bad-code` | Wrong join code. | Let the player type it again. |
| `bad-address` | The address is not usable. | Show the sentence. |
| `offline` | The hub could not be reached, or its answer was cut off. | Show the sentence; the helper keeps retrying. |
| `not-hub` | The other side is not a Verse Companion hub, or answered nonsense. | Show the sentence. |
| `version` | The other hub speaks another protocol version. | Show the sentence. |
| `auth` | The hub does not know this account (any more). | `conn.state` turns to `refused`; offer a new account. |
| `port` | Hosting could not open its port. | Show the sentence, offer another port. |
| `refused` | A remote hub refused without giving a code. | Show the sentence. |

A remote hub's own codes are passed through, so treat an unknown code like
`not-allowed`: show the sentence.

Messages that can appear on any call:

| Code | Message | When |
|---|---|---|
| `no-account` | Choose a handle first. | `/api/hub/do` without an account. |
| `bad-request` | This hub does not know how to do “me.fly”. It may be an older version. | Unknown operation name. |
| `bad-request` | The request was not understood. | An argument has the wrong type (`{"display":7}`). |
| `rate` | That is a lot of taps at once. Wait a moment and try again. | More than 40 operations in a burst. |
| `rate` | Too many requests. Try again in *N* seconds. (Or: "… in a second.") | *(remote)* the hub's limit per network address. |
| `rate` | The hub asked to slow down. Try again in a moment. | *(remote)* a hub that gave no sentence. |
| `auth` | The hub does not know this account. | *(remote)* the account was removed. |
| `offline` | Cannot reach the hub. Check the address, and that the hub is running. | *(remote)* |
| `offline` | The hub's answer was cut off or too large. | *(remote)* |
| `not-hub` | That address did not answer like a Verse Companion hub. | *(remote)* |
| `not-hub` | The hub sent an answer this helper does not understand. | *(remote)* |
| `refused` | The hub refused (403). | *(remote)* the number is the HTTP status. |

Sentences in `conn.detail`:

| `conn.state` | Sentence |
|---|---|
| `refused` | The hub does not know this account any more. You can make a new one. |
| `offline` | Any of the `offline`, `not-hub` or `refused` sentences above, or: The hub sent more data than this helper accepts. |

Every sentence, by operation, is in sections 3 and 6. Appendix A has them all
in one list.

---

## 9. Limits

| What | Limit |
|---|---|
| Accounts on one hub | 5000 |
| Friends per player | 200 |
| Open friend requests | 50 sent, 100 received |
| Blocked players | 200 |
| Ships in a player's list | 60 |
| Party members | 40 |
| Open invites per party | 20 |
| Party chat lines kept | 100 |
| Beacons per player | 3 at a time; 50 answers each; 5 to 180 minutes (default 30) |
| Group posts per player | 2 at a time; 50 asks each; 1 to 50 slots; 15 to 720 minutes (default 120) |
| Orgs per player | 3 |
| Orgs on one hub | 500 |
| Members per org | 500 |
| Ranks per org | 2 to 12 |
| Announcements per org | 100 kept |
| Operations per org | 200; removed 30 days after they end |
| Slot roles per operation | 12 |
| Ledger lines per org | 500 kept |
| Open applications / open invites per org | 100 each |
| Bans per org | 200 |
| Stances per org | 100 |
| Notices per player | 50 kept |
| Ready check | 60 seconds; shown for 10 more minutes |
| Idle party | removed after 12 hours with no member online |
| Operations per account | 40 in a burst, then 2 a second |
| Body of `/api/hub/do` | 64 KB |
| Body of the other POST routes | 4 KB |
| A remote hub's answer | 2 MB per answer, 8 MB in all, or the helper shows `offline` |

Text lengths are given with each field and operation.

---

## 10. Demo mode

Start the helper with `-demo`. `conn.mode` is `demo`, `state.hub.demo` is
true. The hub lives in memory: it starts fresh every time the helper starts,
and the account is not saved (a restart asks for a handle again). Joining and
hosting are refused in demo mode. Everything else works exactly as on a real
hub, including the limits.

### Who and what is on it

Hub name "Demo hub", message of the day "Everything on this hub is made up:
the players, the orgs and the posts."

| Handle | Display | Shown as | Doing | Place | Ship | Listed ships |
|---|---|---|---|---|---|---|
| Vex_Ardent | Vex | online | Mining run | Aaron Halo | MOLE | MOLE, Prospector, Cutlass Black |
| MoleRat | | busy | Waiting on the refinery | ARC-L1 Wide Forest Station | Prospector | Prospector, ROC |
| Kestrel-9 | Kestrel | online | Bounty hunting | Crusader | Gladius | Gladius, Vanguard Warden |
| Juno_Wraith | Juno | away | Back in ten | Area18 | | Prospector |
| OldManTibbs | Tibbs | offline (seen 3 hours ago) | Hauling | Lorville | Caterpillar | Caterpillar, Hull A |
| Sable_Quill | Sable | online | Medical standby | Orison | Cutlass Red | Cutlass Red |
| Brix | | offline (seen 26 hours ago) | | | | Aurora MR |
| Nova_Finch | Nova | online | Salvage | Yela asteroid belt | Vulture | Vulture, Cutter |
| DocHalloran | Doc | online | Dispatch | Orison | Apollo Medivac | Apollo Medivac, Cutlass Red |
| Rook_Marlow | Rook | busy | Contract work | Pyro | Hornet | Hornet, Redeemer |

All ten take party invites from anyone (`open` is true). They never come
online or go offline by themselves.

Three orgs:

| Org | Owner | Recruiting | Colour | Focus | Members (rank) |
|---|---|---|---|---|---|
| [MDW] Meridian Deep Works | Vex_Ardent | apply | `#35d0c0` | mining, industry, logistics | Vex_Ardent (Leader), MoleRat (Officer), Nova_Finch (Veteran), OldManTibbs (Member), Brix (Recruit) |
| [LNTN] Lantern Court | DocHalloran | open | `#f87171` | medical, rescue | DocHalloran (Leader), Sable_Quill (Officer) |
| [BKC] Black Kite Company | Rook_Marlow | apply | `#a78bfa` | mercenary, pvp, security | Rook_Marlow (Leader), Kestrel-9 (Veteran) |

Meridian Deep Works is the full one: a message of the day; two announcements
("Welcome to the Deep Works", pinned, and "Refinery rota this week"); three
operations ("Aaron Halo mining night" in 26 hours with four slot roles and
four answers, "Salvage sweep" in 3 days, "Org meeting" in 6 days); three
ledger lines with a balance of 532,000; stances towards Lantern Court (ally)
and Black Kite Company (neutral), and theirs back (friendly, unfriendly); an
open application from Juno_Wraith.

Also seeded: the party "Halo run" (Vex_Ardent leads, with MoleRat and
Nova_Finch; open; objective, rally point, voice note and two chat lines); two
beacons (Kestrel-9, escort, for the whole hub; MoleRat, refuel, for MDW
only); three group posts for the whole hub ("Salvage sweep, two scrapers
wanted" by Nova_Finch, "Bounties tonight, bring a fighter" by Kestrel-9,
"Rescue standby crew" by DocHalloran).

### What a new player gets

Right after `POST /api/hub/account` in demo mode the player:

* is friends with Vex_Ardent, MoleRat, Kestrel-9, Sable_Quill and OldManTibbs;
* has a friend request from Nova_Finch;
* is a member of Meridian Deep Works as **Officer** (so the member, announce,
  operations, diplomacy and ledger tools all show; `manage` does not);
* has a party invite from Vex_Ardent to "Halo run";
* has an org invite from DocHalloran to Lantern Court;
* has five unread notices about the above;
* is the hub's admin (`state.hub.admin` is true).

### Scripted reactions

The made-up players answer what the player does. Times are from the moment
the operation succeeds and can be up to a second longer.

| The player does | What happens | After |
|---|---|---|
| `friend.add` to a made-up player | They accept. Notice "X accepted your friend request." | 3 s |
| `party.invite` a made-up player who is in no party | They join the party. | 3 s |
| `party.invite` one who is in a party (Vex_Ardent, MoleRat, Nova_Finch at the start) | They decline. Notice "X is busy in another party right now." | 3 s |
| `party.join` a party led by a made-up player ("Halo run") | The leader writes "Welcome aboard, <handle>. Pick a role when you are ready." | 2 s |
| | The leader starts a ready check; the other made-up members answer ready one by one. The player has 60 seconds to answer. | 8 s, then every 2 s |
| `party.ready` with `start` (the player leads) | Each made-up member answers ready. | 2 s, 4 s, 6 s… |
| `party.say` | The first made-up member replies with one of: "Copy.", "On it.", "Give me two minutes.", "Sounds good.", "Heading your way." | 3 s |
| `beacon.post` | One made-up player who can see the beacon answers "coming" (medical: Sable_Quill; rescue: DocHalloran; combat, escort: Kestrel-9; refuel, repair: MoleRat; otherwise, or if that one cannot see it, the first of Vex_Ardent, Sable_Quill, Kestrel-9, MoleRat, DocHalloran, Nova_Finch who can). Notice "X is on the way to your beacon." | 5 s |
| `lfg.post` | The first of Kestrel-9, Juno_Wraith, Sable_Quill, OldManTibbs, Vex_Ardent who can see the post asks to join, with the note "Count me in. I can bring the <ship>." | 6 s |
| `lfg.answer` with `accept:true` for a made-up player | They join the party (unless they are in another one). | 3 s |
| `lfg.ask` on a made-up player's post | They accept: a party invite and the notice "X accepted you for “…”. You are invited to the party." | 4 s |
| `org.apply` to Black Kite Company | Rook_Marlow accepts (nothing happens if the player is in three orgs by then). | 6 s |
| `org.invite` a made-up player | They accept and join. | 4 s |
| `org.op` (new or edited) | Up to three made-up members answer: yes, maybe, yes. | 4 s, 7 s, 10 s |

The made-up players' beacons and group posts never run out.

---

## 11. Flows

What the player sees at each step, and the calls behind it.

### First run (built-in hub)

1. The Social screen loads `GET /api/hub/state`: `conn.mode` is `local`,
   `conn.state` is `needs-account`, `state.hub` is the short form (name "Verse
   Companion hub", 0 players).
   **Player sees:** "Choose a handle" with one text field.
2. `POST /api/hub/account {"handle":"…"}`.
   **Player sees:** a refusal sentence under the field, or the Social screen:
   empty friends list, no party, the boards. `state.hub.admin` is true: the
   first account made on the PC that owns a hub runs it.
3. Alone on a hub there is nobody to add yet. Offer the two ways to get
   company: "Host for friends" and "Join a friend's hub".

### Hosting (the player shares their hub)

1. **Player sees:** a "Host for friends" switch (only when
   `conn.hosting.canHost`), optionally a field for the hub's name.
2. `POST /api/hub/host {"on":true,"name":"Friday crew"}`. On Windows the
   firewall may ask on the PC, at this moment, whether to allow the program:
   say so on the screen.
3. **Player sees:** "Your hub is shared." The join code
   (`conn.hosting.code`), large, with a copy button. One address per entry of
   `conn.hosting.addresses`, as `http://<address>:<port>` (`https://` when
   `conn.hosting.https`). A note that these addresses work on the same network
   and that section 12 covers friends elsewhere.
   On refusal with code `port`: the sentence, and a field for another port.
4. Friends join (next flow). They appear in `state.hub.users` and can be
   found with `user.find`. The host manages them with the `admin.*`
   operations.
5. `POST /api/hub/host {"on":false}` stops sharing. **Player sees:** the
   switch off. Friends' helpers show `offline`; nothing is lost, and sharing
   again later brings everyone back with the same code and accounts.

Hosting does not need the host to have chosen a handle first, but they will
want one to be visible to their friends.

### Joining (the player uses a friend's hub)

1. **Player sees:** fields for the address and the join code, and a "Check"
   button.
2. `POST /api/hub/test {"url":"…"}`.
   **Player sees:** the hub's name and message, how many players, and
   warnings where needed: different version (`sameVersion` false), closed for
   new players (`registration` is `closed` and `haveAccount` false), not
   encrypted (`encrypted` false) for an address outside the home network.
   With `haveAccount` true: "You have been here before", and no code or
   handle is needed.
3. `POST /api/hub/join {"url":…,"code":…,"handle":…}`.
   **Player sees:** a refusal sentence (wrong code, handle taken, …), or the
   Social screen of the other hub. `conn.mode` is now `remote`, `conn.url` the
   address. Show the hub's name (`state.hub.name`) somewhere permanent so the
   player knows whose hub they are on.
4. While joined, watch `conn.state`:
   * `offline`: a banner with `conn.detail`. The helper retries by itself.
     The last known state can stay on screen, greyed out.
   * `refused`: "The hub does not know this account any more." with a form
     for a new account: `POST /api/hub/account {"handle":…,"code":…}`.
5. `POST /api/hub/leave` goes back to the built-in hub.
   **Player sees:** their own hub again (`conn.mode` `local`). The account on
   the friend's hub is remembered for next time.

Each hub is a world of its own: friends, parties and orgs on the friend's hub
are not the ones on the built-in hub. A helper that hosts cannot join another
hub at the same time (stop hosting first).

### Hub only (`-hub`)

For a small server that is always on. Nobody plays on that machine.

1. The person who runs it puts their own handle in `config.json` as
   `"hubAdminHandle"`, then starts `versecompanion -hub` (with
   `-config <file>` if the settings are elsewhere). The program prints the
   hub's name, the join code and the addresses, and saves its data in
   `data/hub/hub.json` next to the settings file. It serves only the hub on
   `hubPort` (8766): no tablet app, no game link.
2. Players use the joining flow above with that address and code.
3. The player whose handle equals `hubAdminHandle` is the hub's admin and
   sees the admin tools in their app. Register that handle first, before
   handing out the join code.
4. The join code is also available to the admin with `admin.code`.

---

## 12. Hosting a hub for friends

*Plain words, for the help screen.*

**What hosting does.** Your helper opens a second door on your PC (port 8766
unless you change it). Only the social hub is behind that door: friends,
parties, orgs. Your tablet app, your game data and your settings are not
reachable through it, and the hub never gets anything from the game.

**Friends on the same network** (same home, same LAN party). Switch on "Host
for friends". The app shows an address such as `http://192.168.1.20:8766` and
a join code. Your friends open "Join a hub" in their app and type both. If
Windows asks whether to allow the program on the network, say yes for private
networks.

**Friends over the internet.** Your PC has to be reachable from outside. Two
ways:

* *Port forwarding.* In your router, forward TCP port 8766 to your PC. Friends
  then use your public address, `http://<your public IP>:8766`. Simple, but
  the connection is not encrypted (see below).
* *A tunnel or a private network.* A private-network tool (the kind that
  gives every friend a private address, such as a mesh VPN) makes it work
  like the same network, and encrypts it for you. A tunnel service gives you
  an `https://…` address that leads to port 8766 on your PC; friends type
  that address. If you use a tunnel or reverse proxy, set
  `"hubTrustProxy": true` in `config.json` so the hub's limits count each
  friend separately. Only set it when the proxy is the only way in.

**Why HTTPS matters.** With a plain `http://` address everything travels in
the clear: the join code, each friend's account key, and what people write.
On your own home network or inside a private network that is fine. Across the
internet it means anyone along the way could read it or pose as one of you.
The app marks such a hub as "not encrypted".

**How to give your hub a certificate.** If you have a domain name and a
certificate for it (for example from Let's Encrypt), put the two files'
paths in `config.json` and restart the helper:

```json
"hubCert": "C:\\certs\\fullchain.pem",
"hubKey": "C:\\certs\\privkey.pem"
```

Friends then use `https://your.name:8766`. The certificate must be a real one
for that name: a home-made (self-signed) certificate is refused by your
friends' helpers. If that is too much trouble, use a tunnel service or a
private network instead; both encrypt for you.

**The join code.** Eight letters and digits, shown on the hosting screen. It
has no look-alike characters (no I, O, 0 or 1) and can be typed in upper or
lower case. A friend needs it once, to make their account. After that their
helper has its own key and the code no longer matters to them. You can make a
new code at any time in the hub's admin tools; friends who are already in stay
in.

**Removing someone.** Open the hub's admin tools, pick the player and remove
them. Their account, and what hung on it, is gone. Then make a new join code
(or close the hub to new players), otherwise they could simply sign up again
with the old code.

**Stopping.** Switch hosting off, or close the helper. Your friends see the
hub as offline. Nothing is lost: when you host again everyone is back.

**Backing up.** Everything the hub knows is in `data\hub\hub.json` next to
the helper. Copy it to keep it safe.

---

## 13. Things that are easy to get wrong

* **Every text on the hub was typed by another player** (and on a remote hub,
  sent by another computer). Put it on the page as text, never as HTML. For
  the multi-line fields use `white-space: pre-wrap`.
* **`display` is not an identity.** It is free text, may be empty and may
  copy someone else's. Show the handle with it.
* **Look at `conn.state` before reading `state`.** Parts can be missing
  (section 3). `party` can be `null`. `notices.items[].ref` can be missing.
* **`by` is not always the same thing.** It is a brief in `beacons`, `lfg`,
  `posts` and `ops`; a user id in `party.invited` and `party.ready`; a handle
  in `invites`, `bans`, `diplomacy[].ours` and ledger lines. `owner` is a user
  id in an org entry and a handle in an org card.
* **`voice`** is text in a party and a boolean in a group post.
* **`members`** is an array in a party and an org entry, a number in an org
  card, in `orgInvites` and inside `ranks[]`.
* **Show buttons from `orgs[].my.perms` and `party.iLead`**, but still handle
  `not-allowed`: ranks change under the player's feet.
* **Clocks.** `until`, `start` and the other timestamps come from the hub's
  clock, which on a remote hub is another machine. For "is the ready check
  still open" use `ready.open`, not the tablet's clock. A countdown can be a
  few seconds off.
* **The four read operations** (`user.find`, `org.search`, `org.view`,
  `admin.users`) answer in `r` and do not touch the state.
* **Edits replace.** `org.post` and `org.op` with an `id`, and `org.ranks`,
  replace the whole thing: send every field again.
* **Text is cut silently** at its limit. Use `maxlength`.
* **Online means the helper is running**, not that the tablet is in the
  player's hand.
* **An account belongs to the PC.** Two tablets paired with one helper are
  the same player.
* **In remote mode calls can be slow** (up to about 12 seconds when the other
  hub is unreachable). Show that something is happening, and do not send the
  same operation twice.

---

## Appendix A: every message a player can see

Grouped by code. Words that change are in *italics*.

**bad-request**

* A handle is 3 to 24 letters, numbers, - or _ (no spaces).
* A ledger line is money in or money out.
* A rank's level is a number from 1 to 100.
* A stance is ally, friendly, neutral, unfriendly, hostile or none.
* A tag is 2 to 6 letters or numbers, such as MDW.
* An operation can have up to 12 kinds of slots.
* An operation lasts between 10 minutes and 24 hours.
* An org has between 2 and 12 ranks.
* An org name is 3 to 40 characters.
* Answer with coming, cant or none.
* Answer with yes, maybe, no or none.
* Choose what kind of help you need.
* Choose what the group will be doing.
* Choose who should see this.
* Deleting the account needs a clear yes.
* Every rank needs a name.
* Give the announcement a title.
* Give the operation a title.
* Give the post a short title.
* Pick a port between 1024 and 65535.
* Pick a start time within the next two years.
* Pick up to four roles.
* Pick up to three things the org focuses on.
* Recruiting is open, apply or closed.
* Registration is open or closed.
* Say how many players you are looking for (1 to 50).
* Say whether you are ready.
* Status is one of: online, busy, away, hidden.
* That audience does not exist for this kind of post. *(kept in the code, not produced by any operation today)*
* That is you.
* That is your own beacon.
* That is your own post.
* That port is the one tablets use. Pick a different one for the hub.
* That slot does not exist in this operation.
* The amount should be a whole number above zero.
* The colour should look like #35d0c0.
* The request was not understood.
* The same rank is listed twice.
* The slot “*role*” is listed twice.
* The top rank must stay above all others.
* There is nothing to send.
* This hub does not know how to do “*operation*”. It may be an older version.
* To go yourself, leave the party.
* Two ranks cannot share the name “*name*”.
* Two ranks cannot share the same level.
* Type at least two letters.
* Type the org's tag (*TAG*) to confirm.
* You cannot do that to yourself.
* You cannot remove yourself here. Delete your own account instead.
* “*word*” is not one of the focus choices.

**not-allowed**

* Demo mode uses a made-up hub that cannot be shared. Start the helper without -demo to host.
* Demo mode uses a made-up hub. Start the helper without -demo to join a real one.
* New ranks must sit below your own.
* Only the owner can change the top rank.
* Only the owner can disband the org.
* Only the owner can hand the org over.
* Only the party leader can do that.
* Only the player who lit the beacon can close it.
* Only the player who posted this can answer.
* Only the player who posted this can close it.
* Only the player who runs this hub can do that.
* That player cannot be invited.
* The top rank cannot be removed.
* This hub is not taking new players right now.
* This org is not recruiting. Ask a member for an invite.
* This org is not taking your application.
* You are connected to someone else's hub. Leave it first, then host your own.
* You are hosting a hub. Stop hosting before you join another one.
* You are not a member of that org.
* You are not in a party.
* You are not in that org.
* You can only change ranks below your own.
* You can only do that to members ranked below you.
* You can only hand out ranks below your own.
* You can only remove ranks below your own.
* You cannot hand out a permission you do not hold yourself.
* You cannot raise a rank to your own level or above.
* You have blocked this player. Unblock them first.
* You need an invite to join that party.
* You own this org. Hand it to another member first, or disband it.
* Your rank in *org name* does not allow that.
* *Handle* is banned from this org. Lift the ban first.
* *Handle* only takes invites from friends and org-mates.

**not-found**

* No open party has that code.
* No player with that handle is on this hub.
* That announcement is gone.
* That application is gone.
* That beacon is gone.
* That friend request is gone.
* That invite is gone.
* That ledger line is gone.
* That operation is gone.
* That org is gone.
* That org is not on this hub.
* That party is gone.
* That player is not a member.
* That player is not banned.
* That player is not in the party.
* That player is not on this hub.
* That post is gone.
* That rank does not exist.
* That request is gone.
* There is no ready check right now.
* They are not on your friends list.
* You are not in a party.

**limit**

* A player can be in three orgs at most. Leave one first.
* Enough people have answered this beacon already.
* That group is full.
* That org is full.
* That party is full.
* That slot is full. Pick another one or answer maybe.
* The ban list is full. Lift an old ban first.
* The calendar is full. Remove old operations first.
* The diplomacy list is full.
* The party is full.
* Their friends list is full.
* They have too many open requests right now.
* This hub cannot hold more orgs.
* This hub is full.
* This org has too many open applications right now.
* Too many open invites. Wait for some answers first.
* Too many players have asked already.
* You already have three beacons out. Close one first.
* You already have two posts up. Close one first.
* You can list up to 60 ships.
* You have too many open friend requests. Cancel some first.
* Your block list is full.
* Your friends list is full.
* Your group is already full.
* *Handle* is already in three orgs and has to leave one first.

**conflict**

* Another org on this hub already has that name.
* Another org on this hub already uses that tag.
* Leave your current party first.
* Move the members of “*rank*” to another rank before removing it.
* That handle is taken on this hub. Try another one.
* This helper already has an account on this hub (*Handle*). You can rename it instead.
* You already answered that request.
* You already asked to join.
* You already asked. Waiting for their answer.
* You are already a member.
* You are already friends.
* You are already in a party. Leave it first.
* *Handle* already has an invite.
* *Handle* is already a member.
* *Handle* is already in the party.

**rate** (with `wait`)

* That is a lot of taps at once. Wait a moment and try again.
* Too many connections for this account. Try again in a moment.
* Too many new accounts from this address. Try again later.
* Too many requests. Try again in *N* seconds.
* Too many wrong join codes. Try again later.
* The hub asked to slow down. Try again in a moment.

**Others**

* `no-account`: Choose a handle first.
* `needs-handle`: Choose a handle for this hub.
* `bad-code`: That join code is not right. Ask the person who runs the hub for it.
* `bad-address`: A hub address looks like http://203.0.113.5:8766 or https://hub.example.org
* `bad-address`: That hub address does not look right.
* `auth`: The hub does not know this account.
* `offline`: Cannot reach the hub. Check the address, and that the hub is running.
* `offline`: The hub's answer was cut off or too large.
* `not-hub`: That address did not answer like a Verse Companion hub.
* `not-hub`: The hub sent an answer this helper does not understand.
* `version`: That hub speaks a different version. Both sides need the same version of Verse Companion.
* `port`: Could not open port *N*. Something else may be using it.
* `refused`: The hub refused (*status*).

**Without a code** (HTTP 400, 401, 500)

* Could not read the request.
* This device is not paired.
* Could not save settings: *reason*

**In `conn.detail` and `conn.hosting.error` only**

* The hub does not know this account any more. You can make a new one.
* The hub sent more data than this helper accepts.
* The shared hub stopped: *reason*

---

## Appendix B: the hub-to-hub protocol

The tablet app never uses this. It is what a helper speaks to somebody else's
hub (and what a `-hub` server answers), given here so the whole system is
written down in one place. It is served on the hub port (8766), never on the
tablet port.

| Route | Auth | Body | Answer |
|---|---|---|---|
| `GET /hub/v1/hello` | none | | `{"ok":true,"name","motd","version","api":1,"needsCode":true,"registration","users"}` |
| `POST /hub/v1/register` | none | `{"handle","code"}` | `{"ok":true,"id","secret"}` |
| `POST /hub/v1/do` | account | `{"op","a"}` | `{"ok":true,"r":{…}}` |
| `POST /hub/v1/state` | account | `{"have":{"<part>":"<hash>"},"wait":<seconds, 0 to 25>}` (may be empty) | `{"ok":true,"rev","parts":{…},"hashes":{…},"gone":[…]}` |

* **Account auth:** header `Authorization: Bearer <id>.<secret>`. The secret
  is made by the hub at registration and returned once; the hub stores only
  its SHA-256.
* **State:** `parts` holds only the parts whose hash differs from `have`;
  `hashes` has the hash of every part the player has now; `gone` lists parts
  in `have` that no longer exist. With `wait` above 0 the hub holds the
  request until something changes or the time is up (a long poll). Holding a
  poll is what makes a player count as online. Part names are those of
  section 5, with one part per org named `org:<orgId>` instead of the `orgs`
  array (the helper builds that array for the tablet).
* **Refusals:** an operation the hub says no to is HTTP 200 with
  `{"ok":false,"error","code"}`. Transport-level refusals use a status: 400
  `bad-request` (not JSON), 401 `auth`, 403 `origin` (the request carried an
  `Origin` header: hubs do not talk to web pages), 403 `bad-code` /
  `not-allowed` / `limit` on register, 404 `not-found` (any other path), 409
  `conflict` (handle taken), 413 `too-large` (body over 64 KB), 429 `rate`
  (with `wait` and a `Retry-After` header).
* **Limits per network address:** 240 requests in a burst, then 20 a second;
  10 new accounts, then one every 6 minutes; 10 wrong join codes, then one a
  minute; 20 wrong account keys, then one every 3 seconds. Per account: 3 long
  polls at a time, and the operation limit of section 9.

---

## Appendix C: settings in config.json

The hub's settings, next to the helper's other settings. Restart the helper
after changing them by hand.

| Setting | Default | Meaning |
|---|---|---|
| `hubUrl` | `""` | The other hub this helper uses. Empty = the built-in hub. Set by `/api/hub/join` and `/api/hub/leave`. |
| `hubHost` | `false` | Share the built-in hub with other helpers. Set by `/api/hub/host`. |
| `hubPort` | `8766` | The port the hub is shared on (also the port of `-hub`). |
| `hubAccounts` | | This helper's account on each hub it has used (`"local"` = the built-in one). Written by the helper. Holds the account keys: do not share the file. |
| `hubCert`, `hubKey` | | Paths of a certificate and its private key (PEM files). With both set, the shared hub is served over HTTPS. |
| `hubTrustProxy` | `false` | The shared hub sits behind one proxy that sets `X-Forwarded-For`; use that header to tell callers apart. |
| `hubAdminHandle` | | `-hub` only: the account with this handle runs the hub. |

`GET /api/settings` shows `hubUrl`, `hubHost` and `hubPort` (read-only there;
change them through the `/api/hub/*` routes). `GET /api/diagnostics` has a
`hub` object for the troubleshooting screen:

```json
{"account":false,"builtIn":{"orgs":4,"parties":3,"players":10,"saved":false},"detail":"","hosting":{"addresses":["192.0.2.2"],"canHost":false,"code":"","error":"","https":false,"on":false,"port":8815},"mode":"demo","parts":0,"rev":63,"started":true,"state":"needs-account","url":""}
```
