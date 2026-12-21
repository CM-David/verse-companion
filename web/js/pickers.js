// Shared pickers for places and ships, built on the bundled game data.
// Used wherever the player names a place or a ship by hand (status, beacons,
// meeting points, operations, hangar lists).
import { api, pickSheet, saved } from './core.js';

let placesP = null, shipsP = null;
export function loadPlaces() { return placesP || (placesP = api('/api/gamedata/places').catch((e) => { placesP = null; throw e; })); }
export function loadShips() { return shipsP || (shipsP = api('/api/gamedata/ships').catch((e) => { shipsP = null; throw e; })); }

const KIND_RANK = { city: 0, planet: 1, moon: 2, station: 3, asteroids: 4, poi: 5, outpost: 6, star: 9 };
const KIND_MANY = { city: 'Cities', planet: 'Planets', moon: 'Moons', station: 'Stations and gateways', asteroids: 'Asteroid bases and clusters', poi: 'Points of interest', outpost: 'Outposts', star: 'Stars' };

// pickPlace resolves to a place name such as "Port Tressler" (or the
// player's own wording), or null when cancelled.
export async function pickPlace({ title = 'Where?', custom = true } = {}) {
  let items = [];
  try {
    const d = await loadPlaces();
    items = d.places.filter((p) => p.k !== 'star')
      .slice().sort((a, b) => a.s - b.s || KIND_RANK[a.k] - KIND_RANK[b.k] || a.n.localeCompare(b.n))
      .map((p) => {
        const parent = p.p >= 0 ? d.places[p.p] : null;
        return { id: p.n, title: p.n, sub: [parent && parent.k !== 'star' ? parent.n : null, d.systems[p.s]].filter(Boolean).join(' · '), group: `${d.systems[p.s]} · ${KIND_MANY[p.k]}` };
      });
  } catch { /* the list is optional: free text still works */ }
  const it = await pickSheet({ title, items, placeholder: custom ? 'Search, or type your own' : 'Search places', empty: 'No place with that name.', custom });
  return it ? it.title : null;
}

// pickShip resolves to a ship name, or null. hangarFirst lists the player's
// own hangar (saved in the Ships tool) at the top.
export async function pickShip({ title = 'Which ship?', custom = true, hangarFirst = true } = {}) {
  let items = [];
  try {
    const d = await loadShips();
    const mine = hangarFirst ? ((await saved.get('hangar', { ships: [] })).ships || []) : [];
    const row = (s, group) => ({ id: s.n, title: s.n, sub: [s.role || s.career, s.crew ? (s.crew === 1 ? 'solo' : 'crew ' + s.crew) : null].filter(Boolean).join(' · '), group });
    items = [
      ...d.ships.filter((s) => mine.includes(s.n)).map((s) => row(s, 'My hangar')),
      ...d.ships.filter((s) => !s.sp && !mine.includes(s.n)).map((s) => row(s, s.kind === 'ship' ? 'Ships' : 'Ground vehicles')).sort((a, b) => a.group.localeCompare(b.group) * -1 || a.title.localeCompare(b.title)),
      ...d.ships.filter((s) => s.sp && !mine.includes(s.n)).map((s) => row(s, 'Special editions')),
    ];
  } catch { /* free text still works */ }
  const it = await pickSheet({ title, items, placeholder: custom ? 'Search, or type your own' : 'Search ships', empty: 'No ship with that name.', custom });
  return it ? it.title : null;
}

// myHangar returns the ship names the player saved in the Ships tool.
export async function myHangar() {
  const d = await saved.get('hangar', { ships: [] });
  return Array.isArray(d.ships) ? d.ships : [];
}
