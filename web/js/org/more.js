// Org fleet, ledger and diplomacy.
import { h, confirmSheet, pickSheet, fmt } from '../core.js';
import { state, hubDo, hubAsk, emblem } from '../hub.js';
import { tap, sync, sigOf, emptyBox, button, field, dialog, plural, agoText } from '../social/ui.js';
import { oneOf } from '../social/boards.js';
import { STANCE, stanceChip, orgTitle, openOrgCard } from './ui.js';

// ---- fleet: the members' listed ships, added up -----------------------------------
export function fleetTab(env) {
  const bar = h('div', { class: 'so-bar' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter by ship or owner', autocomplete: 'off', autocapitalize: 'off' });
  const list = h('div', { class: 'card' });
  const el = h('div', { class: 'so-tab' }, bar, h('div', { class: 'og-filter' }, search), list);
  let last = null;
  search.addEventListener('input', () => { if (last) { list._sig = ''; refresh(last); } });
  function refresh(org) {
    last = org;
    const fleet = org.fleet || [];
    const total = fleet.reduce((n, f) => n + f.count, 0), max = fleet.reduce((n, f) => Math.max(n, f.count), 1);
    sync(bar, sigOf(org.id, total, fleet.length), () => [
      h('div', { class: 'grow' }, h('b', { text: total ? `${plural(total, 'ship')} · ${plural(fleet.length, 'type')}` : 'Fleet' }),
        h('div', { class: 'muted', text: 'Added up from the ship lists members keep under Social, Me and hub. Nothing is read from anyone’s game.' })),
      button('Edit my ship list', '', () => env.go('social', { tab: 'hub' }), 'ship')]);
    const q = search.value.trim().toLowerCase();
    const shown = q ? fleet.filter((f) => (f.ship + ' ' + f.owners.join(' ')).toLowerCase().includes(q)) : fleet;
    sync(list, sigOf(org.id, shown, q), () => shown.length ? h('div', { class: 'og-fleet' }, shown.map((f) => h('div', { class: 'og-fleet-row' },
      h('div', { class: 'og-fleet-name so-wrap', text: f.ship }),
      h('div', { class: 'og-fleet-bar', role: 'img', 'aria-label': `${f.count} listed` }, h('i', { style: { width: Math.max(4, (f.count / max) * 100) + '%' } })),
      h('b', { class: 'og-fleet-n', text: '×' + f.count }),
      h('div', { class: 'og-fleet-own muted so-wrap', text: f.owners.join(', ') }))))
      : emptyBox(fleet.length ? '' : 'No ships listed yet', fleet.length ? 'Nothing matches that filter.' : 'When members list their ships under Social, Me and hub, the fleet adds up here.'));
  }
  return { el, refresh };
}

// ---- ledger: a hand-kept notebook of money in and out -----------------------------
export function ledgerTab() {
  const top = h('div', { class: 'card' });
  const list = h('div', { class: 'card' });
  const el = h('div', { class: 'so-tab so-narrow' }, top, list);
  function add(org) {
    const kind = oneOf([{ value: 'in', label: 'Money in' }, { value: 'out', label: 'Money out' }], 'in');
    const amount = h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: 1, placeholder: 'aUEC' });
    const what = field('What for', { max: 80, placeholder: 'For example: Quantanium sale' });
    const who = field('Who (optional)', { max: 40, placeholder: 'Who paid or was paid' });
    const names = h('div', { class: 'chips' }, (org.members || []).slice(0, 14).map((m) => h('button', { type: 'button', class: 'chip', text: m.handle, onclick: () => { who.input.value = m.handle; } })));
    dialog({ title: 'Add a ledger line', ok: 'Add', done: 'Line added.', body: [kind.el, h('label', { class: 'field' }, h('span', { text: 'Amount' }), amount), what.el, who.el, names],
      send: ({ fail }) => {
        const n = Math.round(Number(amount.value));
        if (!(n >= 1)) { fail('The amount should be a whole number above zero.'); return false; }
        return hubDo('org.ledger', { orgId: org.id, entry: { kind: kind.value, amount: n, what: what.value, who: who.value } });
      } });
  }
  async function remove(btn, org, l) {
    if (!(await confirmSheet('Remove this line?', `${l.kind === 'in' ? '+' : '−'}${fmt.int(l.amount)} aUEC${l.what ? ' · ' + l.what : ''}. The balance is corrected.`, 'Remove', true))) return;
    tap(btn, () => hubDo('org.ledgerRemove', { orgId: org.id, id: l.id }), 'Line removed.');
  }
  function refresh(org) {
    const my = org.my || { perms: {} };
    const lg = org.ledger || { balance: 0, lines: [] };
    sync(top, sigOf(org.id, lg.balance, my.perms.ledger), () => [
      h('h3', null, 'Org balance', my.perms.ledger ? h('span', { class: 'right' }, button('Add a line', 'small primary', () => add(org), 'plus')) : null),
      h('div', { class: 'og-balance' }, (lg.balance < 0 ? '−' : '') + fmt.int(Math.abs(lg.balance)), h('small', { text: ' aUEC' })),
      h('p', { class: 'fine', text: 'A hand-kept notebook: members with the right rank write down what came in and what went out. Nothing reads anyone’s money in the game.' })]);
    const lines = lg.lines || [];
    sync(list, sigOf(org.id, lines, my.perms.ledger), () => lines.length ? h('div', { class: 'so-list' }, lines.map((l) => h('div', { class: 'so-row og-line' },
      h('div', { class: 'so-main' }, h('span', { class: 'og-sign ' + l.kind, 'aria-hidden': 'true', text: l.kind === 'in' ? '+' : '−' }),
        h('span', { class: 'grow so-who' }, h('span', { class: 'so-wrap', text: l.what || (l.kind === 'in' ? 'Money in' : 'Money out') }),
          h('span', { class: 's', text: [l.who, fmt.day(l.at), 'entered by ' + l.by].filter(Boolean).join(' · ') }))),
      h('div', { class: 'so-acts' }, h('b', { class: 'og-amount', text: (l.kind === 'in' ? '+' : '−') + fmt.int(l.amount) }),
        my.perms.ledger ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove this line', onclick: (e) => remove(e.currentTarget, org, l) }, '✕') : null))))
      : emptyBox('No lines yet', my.perms.ledger ? 'Add the first one: a sale, a payout, a purchase.' : 'Members with the ledger permission add lines here.'));
  }
  return { el, refresh };
}

// ---- diplomacy: where this org stands with others ----------------------------------
export function diplomacyTab(env) {
  const bar = h('div', { class: 'so-bar' });
  const list = h('div', { class: 'card' });
  const el = h('div', { class: 'so-tab so-narrow' }, bar, list);
  function stanceForm(org, other, ours) {
    const stance = oneOf([...Object.entries(STANCE).map(([value, x]) => ({ value, label: x[0] })), { value: 'none', label: 'No stance' }], ours ? ours.stance : 'neutral');
    const note = field('Note for your members (the other org does not see it)', { max: 200, value: ours ? ours.note : '' });
    dialog({ title: 'Stance on ' + orgTitle(other), done: 'Stance saved.', body: [stance.el, note.el, h('p', { class: 'fine', text: 'A stance is one-sided. The other org sees which stance you chose, not the note.' })],
      send: () => hubDo('org.stance', { orgId: org.id, otherId: other.id, stance: stance.value, note: note.value }) });
  }
  async function addOrg(btn, org) {
    const r = await tap(btn, () => hubAsk('org.search', {}));
    if (!r) return;
    const known = new Set((org.diplomacy || []).filter((d) => d.ours).map((d) => d.org.id));
    const items = (r.orgs || []).filter((o) => o.id !== org.id && !known.has(o.id)).map((o) => ({ id: o.id, title: orgTitle(o), sub: plural(o.members, 'member'), org: o }));
    const it = await pickSheet({ title: 'Which org?', items, placeholder: 'Search orgs on this hub', empty: 'No other org on this hub.' });
    if (it) stanceForm(org, it.org, null);
  }
  function refresh(org) {
    const my = org.my || { perms: {} };
    const ds = org.diplomacy || [];
    sync(bar, sigOf(org.id, my.perms.diplomacy), () => [
      h('div', { class: 'grow' }, h('b', { text: 'Diplomacy' }), h('div', { class: 'muted', text: 'Where your org stands with other orgs on this hub, and where they say they stand with you.' })),
      my.perms.diplomacy ? button('Add an org', 'primary', (b) => addOrg(b, org), 'plus') : null]);
    sync(list, sigOf(org.id, ds, my.perms.diplomacy, Math.floor(Date.now() / 60000)), () => ds.length ? h('div', { class: 'so-list' }, ds.map((d) => h('div', { class: 'so-row' },
      h('button', { type: 'button', class: 'so-main', onclick: () => openOrgCard(d.org.id, env) }, emblem(d.org, 44),
        h('span', { class: 'grow so-who' }, h('span', { class: 'so-name' }, h('b', { text: orgTitle(d.org) })),
          h('span', { class: 's', text: [plural(d.org.members, 'member'), d.ours && d.ours.note ? d.ours.note : '', d.ours ? `set by ${d.ours.by} ${agoText(d.ours.at)}` : ''].filter(Boolean).join(' · ') }))),
      h('div', { class: 'so-acts' }, d.ours ? stanceChip(d.ours.stance, 'We: ') : h('span', { class: 'chip off', text: 'We: no stance' }),
        d.theirs ? stanceChip(d.theirs.stance, 'They: ') : null,
        my.perms.diplomacy ? button('Change', '', () => stanceForm(org, d.org, d.ours), 'edit') : null))))
      : emptyBox('No stances yet', my.perms.diplomacy ? 'Add an org to say whether it is an ally, friendly, neutral, unfriendly or hostile.' : 'Members with the diplomacy permission set them.'));
  }
  return { el, refresh };
}
