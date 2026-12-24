# Verse Companion

A touch-screen companion for Star Citizen on an iPad.

A small helper program runs on the gaming PC. It reads the game's own local
telemetry service and serves the screens to Safari on an iPad (or any tablet or
phone) on the same home network. Nothing is installed on the iPad.

**Unofficial fan-made tool.** Not endorsed by or affiliated with Cloud Imperium
Games or Roberts Space Industries. Star Citizen® is their trademark. This tool
is free: it must not be sold or put behind a paywall (see
[Rules this tool follows](#rules-this-tool-follows)).

- [Quick start](#quick-start)
- [The screens](#the-screens)
- [Playing with other people](#playing-with-other-people-social-and-org)
- [Settings and files](#settings-and-files)
- [If something does not work](#if-something-does-not-work)
- [What has and has not been tested](#what-has-and-has-not-been-tested)
- [Rules this tool follows](#rules-this-tool-follows)
- [Building it yourself](#building-it-yourself)
- [Credits](#credits)

## Quick start

You need: Star Citizen Alpha 5.0 or later (the version that added Game
Telemetry), a Windows 10 or 11 gaming PC, and an iPad on the same Wi-Fi. The
app is written for Safari on iPadOS 15 or later; an Android tablet or a phone
with a current browser works too.

1. **On the PC**, copy `VerseCompanion.exe` into a folder of its own (it keeps
   its settings next to itself) and run it. A console window opens and shows an
   address such as `http://192.168.1.20:8765` and a 6-digit pairing PIN. (A PC
   with a VPN or virtual machines has several addresses: the helper lists the
   most likely one first and the others below it.)
   - While it runs, a Verse Companion icon sits in the Windows notification
     area (bottom right; it may be behind the **^** arrow). Click it to see
     whether the game is connected, copy the address or the PIN, open the app
     on the PC, or quit.
   - Windows SmartScreen may say the program is unrecognised, because it is not
     signed. Choose **More info**, then **Run anyway**.
   - Windows Firewall asks whether to allow it. Allow it on **Private
     networks**. Without that the iPad cannot reach it.
2. **In Star Citizen**, open **Options > Comms, FOIP, VR & Head Tracking** and
   set:
   - **Game Telemetry** = Yes
   - **Game Telemetry Actions** = Yes (this is what lets the tablet's buttons
     work; leave it off if you only want read-outs)
   - **Game Telemetry Debug Info** = Yes (optional: adds frame rate, ping and
     server health for the Performance tool)
3. **On the iPad**, open Safari, go to the address from step 1 and type the PIN.
4. In Safari tap **Share**, then **Add to Home Screen**. Opened from the Home
   Screen it runs full screen like an app. (It may ask for the PIN once more:
   the Home Screen copy keeps its own pairing.)

The helper finds the game's telemetry passphrase by itself. If it cannot, the
iPad shows what to do (there is a **Game Telemetry Passphrase** button in the
same options page that copies it, and a box in Settings to paste it into).

### Try it without the game

Run `VerseCompanion.exe -demo`. It plays a made-up looping flight (take-off,
quantum jump, mining, a missile warning, landing, a walk on foot, a drive in a
ground vehicle) so every
screen has something to show. Buttons work against the fake ship. The top bar
says **Demo data** the whole time. In this mode Social and Org are filled with
made-up people so you can try those too.

## The screens

The bar on the left (bottom, when the iPad is upright) switches screens. The
app moves between **On Foot**, **Flight** and **Ground** by itself when you sit
down in a ship or a ground vehicle, or leave it; that can be switched off in
Settings.

On Foot, Flight and Ground are made of panels you can move. Tap **Arrange** in
the top bar: every panel shrinks to its title, and you drag it to the place
and column you want, or tap Hide to put away one you never look at. Done
brings the screen back, Reset puts everything where it started. The
arrangement is kept on the PC, so every paired tablet shows the same one.

### On Foot

Health, oxygen, food, water, body temperature, heart rate and intoxication;
your surroundings (outside temperature, air, pressure, gravity, radiation);
where you are, with the local law and armistice state; your balance with what
you earned and spent this session; the tracked contract and its objectives; a
pad of on-foot buttons; and a log of what happened this session.

### Flight

A cockpit: speed, altitude, vertical speed, heading, G, hydrogen and quantum
fuel, boost, shields by face, hull, power, weapons, the warning lights the ship
itself shows, quantum drive state with destination, time and distance left.
Ground vehicles get the same screen with the parts that apply.

Below it are **button pads** (Flight, Power, IFCS, Modes, Mining, Scan,
Salvage, Weapons, Emergency). Buttons show the live state of what they control
where the game reports it (lights on, gear down, and so on). The pad for
mining, scanning or salvage opens by itself when you switch the seat to that
mode. Tap ✎ to rearrange, rename, recolour, add or remove buttons and pads.
Dangerous buttons (eject, self-destruct, emergency exit, jettison) must be held
down to confirm.

The buttons use the actions the game itself offers to companion tools. It does
not offer weapon fire, countermeasures or target locking, so neither does this.

### Ground

For the driver's seat of a rover, buggy, tank or hover bike. The game has no
driving actions a companion tool may trigger (no horn, brakes or throttle), so
this screen offers what does apply on the ground:

- the vehicle's name, speed, heading, altitude, hull and, where it has them,
  shields and fuel. Each read-out appears only if the game reports it.
- **Quick controls**: the seat mode (Drive, Guns, Mining, Scan), lights, doors
  and door locks, each showing its live state.
- **Power** tiles: power, engine, weapons and shields can be tapped on and off.
- Button pads of its own: Drive, Mining (for a ROC), Weapons and Emergency.
  The pads follow the seat mode like the ones on Flight, and can be edited.

If the game reports nothing for the vehicle you are sitting in, the left side
says so and the buttons stay usable.

In practice the game reports no vehicle at all for a ground vehicle: seen with
the Greycat MXC, where it sends only the driver's seat, the seat mode and the
weapons. The screen recognises that seat, names the vehicle from it and shows
the seat mode and weapons; the buttons work but cannot show on or off.

### Mining

- **Scan**: type a scan signature and see which rock types it can be, and how
  many rocks of each.
- **Break**: can your lasers break this rock? Pick ship, laser heads, modules
  and gadget, type the rock's mass and resistance, and see what would help if
  you fall short. Loadouts can be saved.
- **Ores**: every ore with its tier, where it is found, and what it is used for.
- **Where**: what can be mined at a place, and the best places for an ore.
- **Targets**: a shopping list of ores you are after (Blueprints can fill it).
- **Haul**: what is in the hold, how full it is, what it is worth at prices
  you enter, and each crew member's share.
- **Refinery**: timers for refinery jobs, with a reminder on any screen when
  one finishes.

The **Controls** button at the end of the tab row opens the ship's scanning
and mining buttons above whichever tab is showing (scan, ping, scan focus,
laser type, the mining modules, and a few ship basics), so you do not have to
go back to Flight for them. They are pads like the ones on Flight: the pad for
the seat's mode opens by itself, and ✎ rearranges them.

### Blueprints

All crafting blueprints in the game files.

- **Browse**: search and filter, see what each blueprint needs, how material
  quality changes the result, and which contracts can reward it.
- **Contracts**: every contract that pays out blueprints, by giver, system and
  type, with how many of its rewards you already own.
- **My list**: the ones you own and a wish list. It adds up the materials for
  everything you want and can send them to the Mining targets.
- **Received**: blueprints the game reported this session, to tick off.

### Social and Org

Switched off for now (see [Playing with other people](#playing-with-other-people-social-and-org)).
When on: Friends, parties with roles and a ready check, rescue and help beacons, a
group finder, and an organisation with ranks, announcements, an operations
calendar, a shared fleet list and a ledger. See
[Playing with other people](#playing-with-other-people-social-and-org).

### More

- **Trip planner**: quantum travel time, distance and fuel between two places
  for your ship, including routes through jump points.
- **System map**: a zoomable map of Stanton, Pyro and Nyx with planets, moons,
  stations and jump gateways, where you are, and a tap to plan a trip.
- **Ships**: specifications for every ship and vehicle in the game files, and
  your own hangar list. With shop prices fetched (see below) each ship also
  shows which dealers sell it for aUEC and at what price.
- **Best components**: the best part for every slot of a ship (power plant,
  cooler, shields, quantum drive, jump module, radar, guns, missiles, mining
  laser), ranked by what you want from it: strongest, quietest, fastest and so
  on. It follows the ship you are in. The ranking is from the numbers in the
  game files, not from play-testing; parts that only fit one ship are left
  out. Pick "Any ship" for the full list of a kind and size. Tap any part
  for all its specs and, with shop prices fetched, the shops that sell it.
- **Shop prices** on those two tools come from [UEX](https://uexcorp.space),
  a price list kept up by players, because the game does not report them.
  Nothing is fetched until you tap **Get shop prices**; the helper then asks
  UEX for its public list (no information about you or your game goes with
  the request) and keeps the answer on the PC until you tap Refresh. Prices
  and stock are what players reported and may differ in your game.
- **Timers**: countdowns for insurance claims, refinery jobs and anything else.
- **Checklists**: tick-off lists (take-off, mining run, salvage, cargo, bunker
  mission, rescue, logging off). Edit them or write your own.
- **Crew split**: fair payouts with weighted shares, expenses and the transfer
  fee.
- **Logbook**: every session: time played, money made and spent, jumps,
  places, ships, deaths.
- **Performance**: frame rate, frame times, video memory, ping, server health,
  and a benchmark recorder.
- **Notes and goal**: a notepad, and a savings goal that follows your balance.

### Warnings

A banner at the top (and a spoken call-out, if you switch on **Voice** in
Settings) for: missile warning, shields low, hull damage, low fuel, coming down
with the gear up, low health or oxygen, body temperature, radiation, quantum
drive calibrated and arrival, objective completed, CrimeStat up. Each can be
switched off. Warnings only tell you things. They never press anything.

## Playing with other people (Social and Org)

> **Switched off for now.** Social and Org are not in the current build: the two
> screens are hidden, the hub does not start and its port is not opened, and
> `-hub` refuses to run. The code is still there (`socialEnabled` in `main.go`),
> and what follows describes how it works when it is switched back on.

There is no central server and no account with anyone. Every helper carries
its own small **hub** that holds friends, parties, beacons, the group finder
and orgs. Out of the box you are alone on yours. To play with others, one
person shares their hub and the others join it.

Everything on a hub is something a player typed or picked: handle, status,
the place and ship they chose to show, the ships they listed. The hub never
receives anything from the game.

**First step for everyone:** open Social and choose a handle.

### Host for friends

On the Social screen open **Me and hub**. Under **Play with friends** switch
on **Let friends use my hub**. The app shows an address such as
`http://192.168.1.20:8766` and an 8-character join code. Windows may ask once
more whether to allow the program on the network: allow it for private
networks.

- **Friends on the same network** tap **Join a friend's hub** in their own
  app and type that address and the code.
- **Friends over the internet** need a way in to your PC:
  - a *private network tool* (a mesh VPN that gives each friend a private
    address) makes it work like the same network and encrypts it; or
  - a *tunnel service* that gives you an `https://` address leading to port
    8766 on your PC (then set `"hubTrustProxy": true` in `config.json`); or
  - *port forwarding* of TCP port 8766 in your router. Simple, but not
    encrypted unless you give the hub a certificate (below).

Only the hub is reachable through that port. Your tablet app, your game data
and your settings are not.

**Why encryption matters.** Over a plain `http://` address the join code, each
friend's account key and everything people write travel in the clear. Inside
your home or a private network that is fine. Across the open internet anyone
along the way could read it or pose as one of you. The app marks such a hub as
not encrypted. If you have a domain name and a real certificate for it, set
`"hubCert"` and `"hubKey"` in `config.json` to the two files and friends can
use `https://your.name:8766`. Self-signed certificates are refused.

**Join code.** A friend needs it once, to make their account. **New join
code** makes a new one at any time; friends who are in stay in.

**Running the hub.** Whoever hosts gets a **Running this hub** card on the
same screen: give the hub a name and a message, close it to new players, and
see everyone on it. To remove someone, open **Players on this hub**, remove
them, then make a new join code so they cannot simply sign up again. The host
can also close any beacon or group post.

**Sending the address to friends.** The app also opens in a browser on the PC
itself (`http://localhost:8765`, paired with the PIN like any other device),
which is the easy place to copy the address and code into a chat.

Switching hosting off, or closing the helper, shows the hub as offline to your
friends. Nothing is lost: host again and everyone is back. The hub's data is
in `data\hub\hub.json`.

### Join a friend's hub

Open **Me and hub**, tap **Join a friend's hub**, type the address and tap
**Check address**. The app shows which hub answered and whether the connection
is encrypted; then enter the join code and the handle you want there. (If you
are sharing your own hub, switch that off first.) Each hub is a world of its
own: friends, parties and orgs on a friend's hub are not the ones on yours.
**Leave this hub** takes you back to your own, and the other one remembers
you.

### A hub that is always on

`VerseCompanion.exe -hub` (or a Linux build, see
[Building it yourself](#building-it-yourself)) runs only the hub, with no game
link and no tablet app, for a small server. Put your own handle in
`config.json` as `"hubAdminHandle"` before you start it, register that handle
first, and hand out the join code it prints.

### What Social and Org do

Social has six tabs:

- **People**: friends with what they say they are doing and where, friend
  requests, finding players by handle, blocking. Tap anyone for their card.
- **Party**: start one or join by invite or party code. Roles and squads, an
  objective and a meeting point, a voice channel note, a ready check, and a
  chat with one-tap quick calls ("On my way", "Need a pickup" and so on).
- **Beacons**: calls for help (medical, pickup, fuel, repairs, escort and so
  on). You say where you are and who should see it (friends, party, an org or
  the whole hub); others answer that they are on the way.
- **Groups**: a group finder: post what you are doing and how many you need,
  or ask to join someone else's.
- **Notices**: what happened while you were not looking. Tapping one opens
  the thing it is about.
- **Me and hub**: your profile (status, what you are doing, where you are and
  what you fly, all picked by you), your ship list, and the hub controls
  described above.

Org starts with **Find or start**: search the orgs on the hub, apply or accept
an invite, or found your own. You can be in up to three. Each org has:

- **Home**: what is coming up and the announcements.
- **Members**: ranks, up to four roles each, inviting, and (for those whose
  rank allows it) promoting, removing and banning.
- **Operations**: a calendar of planned operations with slots to sign up for,
  Yes / Maybe / No answers, and **Remind me**, which sets a timer on the
  tablet.
- **Fleet**: every ship the members listed, counted, with who brings what.
- **Ledger**: a shared record of what came in and went out. It is a notebook:
  it moves no money in the game.
- **Diplomacy**: how the org stands towards other orgs on the hub.
- **Manage**: your own membership, applications, invites and bans, the org's
  settings, and the ranks with what each may do.

A red dot on Social or Org in the side bar means something there is waiting
for you.

`docs/hub-api.md` describes the hub in full.

## Settings and files

Most settings are on the iPad under **Settings**. The helper keeps two things
next to the program:

- `config.json`: port, pairing PIN, paired devices, and the options from the
  Settings screen. Delete it to start again from scratch.
- `data\`: everything you saved (pads, hangar, checklists, notes, logbook,
  blueprint lists, mining notes and so on). Copy this folder to back it up or
  move it to another PC.

Things you may want to change by hand in `config.json` (restart the helper
afterwards):

| Setting | Meaning |
|---|---|
| `port` | The port the iPad connects to (8765). |
| `pin` | The pairing PIN. |
| `tokens` | Paired devices. Empty the list to unpair everything. |
| `passphrase` | The game telemetry passphrase, if it is not found automatically. |
| `gameDir` | The folder that holds `LIVE` / `PTU`, if the game is somewhere unusual. |
| `pushHz` | How many updates a second the iPad gets (1 to 20, normally 10). |
| `useGameLog` | Also read `Game.log` for things telemetry does not carry (deaths). |

Command-line options: `-demo` (made-up flight), `-config <file>` (use another
settings file), `-hub` (run only the social hub, for hosting it on a server).

### Optional: key buttons

A pad button normally sends one of the game's own actions. For things the game
does not offer as an action you can make a button press a key or key
combination on the PC instead. This is off until you switch on **Key buttons**
in Settings, it only presses keys while Star Citizen is the active window, and
each tap presses the key once: there are no macros, sequences or repeats.

On Foot comes with a **Weapons** pad of key buttons, because the game offers no
actions for hand weapons: sidearm, primary, secondary, multi-tool, melee,
reload, holster, fire mode, grenade and weapon light. They use the game's usual
keys; change any of them with ✎ if yours differ.

### Optional: auto-read the mining scan

The game's telemetry does not carry what a mining scan shows, so the Mining
screens normally work from numbers you type. With **Auto-read the mining
scan** switched on (Settings > Helper, Windows only, off to start with) the
helper reads them off the game's own picture instead:

- It takes a picture of the game window, in memory, and gives it to the text
  reader built into Windows. The picture is never saved and never leaves the
  PC. Only the numbers it finds go to your paired tablets.
- It only looks while the game reports your seat in mining or scanning mode
  and the game window is in front.
- The scanner's own number (written like "21,350") fills in **Scan**. Mass,
  resistance and instability from the RESULTS panel fill in **Break**. A rock
  is passed on when its mass and its resistance were both read, the same way
  twice in a row; the instability comes with it when it could be read.
- Settings > Helper shows what it is doing, and the diagnostics page shows
  the last text it saw (kept in memory only).

This is experimental. Windows' text reader finds the panel's RESULTS title;
the helper then reads the digits under it itself, by comparing them with
digit shapes taken from screenshots: 9 panels of an Argo MOLE (pilot's seat
and mining turrets) and 2 of a MISC Prospector, game 5.0 at 2560x1440. What
that means:

- A panel it cannot match comes back as nothing rather than as a guess. In
  the tests, a panel read with shapes learnt only from the other panels comes
  out right 6 times in 11, empty or without its instability the other 5, and
  wrong in none.
- It has read rocks correctly in the live game from a Prospector. Expect it
  to take a few seconds, and to miss some rocks altogether.
- Numbers drawn in red are not read (the game draws a high instability that
  way), and neither is a panel over snow or other bright ground.
- Other ships, other screen sizes and other game versions have not been
  tried. Their panels will mostly read as nothing until screenshots of them
  have been added (see `autoread_test.go`).
- The tablet only uses a scanner number it can find in its game data, which
  is older than game 5.0 and lacks some of the newer rocks.
Always check the numbers against your own scan panel. To see what it makes of
a screenshot of yours, run `VerseCompanion.exe -readimage <picture file>`.

Reading the screen is not one of the interfaces Cloud Imperium designates for
companion tools. Read the licence in `third_party/starcitizen-sdk` and decide
for yourself before switching it on.

## If something does not work

- **The iPad cannot open the address.** Both devices must be on the same
  network (not a guest network that isolates devices). If the helper listed
  more than one address, try the others: the right one usually starts like the
  iPad's own Wi-Fi address. Check that the firewall allowed the helper on
  private networks. If the PC's network is set to
  "Public" in Windows, change it to "Private" or allow the helper for public
  networks too.
- **"Waiting for the game".** Star Citizen is not running, or Game Telemetry is
  off. Telemetry only flows once you are past the main menu.
- **"Passphrase needed" or "Passphrase not accepted".** In the game's options
  page press **Game Telemetry Passphrase** (it copies the passphrase), then on
  the iPad open Settings > Game connection and paste it there.
- **Buttons say the game refused.** Game Telemetry Actions is off, or the
  action does not apply right now (for example landing gear while on foot).
  The game also limits how fast actions can be sent.
- **Numbers freeze.** The top bar shows the link state. "Stalled" means the
  game stopped sending (loading screens do this). It picks up again by itself.
- **The screen dims.** Switch on **Keep screen awake** in Settings.
- **No voice.** Switch on **Voice** in Settings, and check the iPad is not on
  silent. Safari only allows speech after you have touched the page once.
- **Start again.** Close the helper and delete `config.json` (and `data\` if
  you also want to lose what you saved).

Settings > Helper on the PC shows a diagnostics page with the details that
help when asking for support.

## What has and has not been tested

This was built without access to the game, a Windows PC or an iPad, so be
ready for rough edges in exactly those places.

Tested:

- The helper against a stand-in game service built from the official telemetry
  interface files (connection, passphrase handling, the live stream, sending
  actions and the refusals the game can answer with).
- Every screen in Chromium at iPad sizes, upright and sideways, with touch
  input, using the demo flight: 126 views, with no script errors and nothing
  running off the screen.
- Social and Org by scripted walk-throughs that tap through the real screens:
  - against the demo hub with its made-up players (45 checks for Social, 47
    for Org); and
  - between two helpers on one machine, one hosting and one joining with the
    join code (44 checks): a wrong code is refused, friend requests, a party
    with chat and a ready check, a beacon, an org with an invite and an
    operation, leaving and coming back, the host switching off and on again,
    and a restart of the host with everything still there.
- The helper's own logic by 45 automated tests, run with Go's race detector
  (`go test -race ./...`): pairing, saved data, session and logbook tracking,
  and the hub's rules (accounts, friends, parties, beacons, groups, orgs, the
  limits, and hub files that were damaged or edited by hand).

Not tested:

- **The real game.** The interface is implemented from Cloud Imperium's
  published SDK (version tag `sc-5.0.4`), but it has never been connected to a
  running Star Citizen client. Expect small surprises in what the game actually
  sends.
- **Windows.** `VerseCompanion.exe` was cross-compiled on Linux and never run.
  The same code was run and tested as a Linux program.
- **Safari on a real iPad.** The code avoids features Safari lacks, but only a
  different browser engine was available for testing. Speech and keeping the
  screen awake are the most likely things to behave differently.
- **Social and Org between real people.** The two helpers in the test ran on
  one machine. Two PCs on a home network, port forwarding, tunnels and HTTPS
  certificates were not tried.

Known limits:

- Game data (ores, rocks, blueprints, ships, places) comes from the game files
  for version 4.10.3 and goes out of date with patches. See
  [Building it yourself](#building-it-yourself) for refreshing it.
- Trip times and break estimates are models. Treat them as good estimates, not
  promises.
- The game's files carry no prices. Anything about money uses prices you type
  in.

## Rules this tool follows

Tools that use the game's telemetry service are covered by Cloud Imperium's
**Star Citizen Developer Terms and Licence**; a copy is in
`third_party/starcitizen-sdk/LICENSE`. If you use, change or share this tool
you should read it. In short, and as this tool applies it:

- **Free.** No price, paywall or paid tier.
- **Own name and look, marked unofficial**, no game logos or artwork.
- **You press every button.** A button sends one documented action, once, when
  you tap it. Nothing is automated: no macros, no sequences, no repeats, and no
  screen update ever triggers an action.
- **Telemetry stays on your devices.** The helper only shows live game data to
  devices you paired with the PIN, on your own network. It does not send it to
  the internet or to anyone else. The one time the helper goes online is when
  you tap Get shop prices: it downloads a public price list and sends nothing
  about you.
- **Social and Org share only what you type or pick.** Your status, location,
  ship and anything else other people see is entered by you. Nothing there is
  filled in from the game's telemetry, and your handle is always typed by you.
- **The screen is only read if you ask.** Auto-read is off unless you switch
  it on, and is the one feature that goes beyond the game's own interface
  (see [Optional: auto-read the mining scan](#optional-auto-read-the-mining-scan)).
- **Game files are not changed.** The helper reads the telemetry passphrase
  from your profile and, optionally, `Game.log`. It writes nothing there.
- The terms ask that people who build on the game's interfaces are 18 or over
  and accept those terms first.

## Building it yourself

Needs Go 1.24 or later (it fetches the toolchain it wants by itself).

    go test ./...
    GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/VerseCompanion.exe .

The web app in `web/` and the data in `gamedata/` are built into the program.
While working on the app, `-web web` makes the helper serve those folders
straight from disk.

**Refreshing game data** after a patch: get a copy of
[scunpacked-data](https://github.com/StarCitizenWiki/scunpacked-data) and run

    python3 tools/build_gamedata.py <scunpacked-data folder> gamedata
    python3 tools/build_extra.py <scunpacked-data folder> gamedata
    go run ./tools/buildloadout <scunpacked-data folder> gamedata

**Telemetry interface**: `third_party/starcitizen-sdk/proto` holds Cloud
Imperium's interface files; `internal/telemetrypb` is the Go code generated
from them with `protoc`, `protoc-gen-go` and `protoc-gen-go-grpc`.

Layout:

| Path | What |
|---|---|
| `main.go`, `live.go`, `telemetry.go`, `passphrase.go`, `gamelog.go`, `store.go`, `config.go` | The helper: web server, game link, session tracking, saved data. |
| `mockgame.go` | The stand-in game used by `-demo` and the tests. |
| `hub*.go` | The social hub. `docs/hub-api.md` describes it. |
| `keys_*.go`, `scancodes.go` | The optional key buttons (Windows only). |
| `web/` | The app: plain HTML, CSS and JavaScript modules, no build step. |
| `gamedata/` | Game data as compact JSON. |
| `tools/` | The scripts that build `gamedata/`. |
| `tools/qa/` | The scripts used to test the app in a browser (see its README). |
| `docs/` | `hub-api.md`: how the tablet app and other helpers talk to a hub. |

## Credits

- Game telemetry interface: Cloud Imperium's Star Citizen SDK, under the Star
  Citizen Developer Terms and Licence (`third_party/starcitizen-sdk`).
- Game data: extracted from the game files by the Star Citizen Wiki's
  [scunpacked-data](https://github.com/StarCitizenWiki/scunpacked-data)
  project. The data itself belongs to Cloud Imperium.
- The rock-breaking formula was cross-checked against
  [BreakabilityChart](https://github.com/mort13/BreakabilityChart) by mort13
  (MIT licence). No code was copied.
- Go libraries: gRPC-Go and genproto (Apache 2.0), Go protobuf and
  golang.org/x/net, sys and text (BSD 3-clause). Their licence texts are in
  `third_party/licenses`.
- The idea of a tablet telemetry companion with these sections comes from
  CitizenSpooner's Spooner Systems for Windows. This is a separate tool that
  shares none of its code, names, artwork or sounds, and it does not connect to
  Spooner Systems' servers.
