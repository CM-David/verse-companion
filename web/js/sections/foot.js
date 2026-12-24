// On Foot: your character's vitals, surroundings, wallet, location and contract.
import { h, clear, fmt, setText, meter, state, en, num, toast } from '../core.js';
import { createPadPanel } from '../pads.js';
import { linkHelp, contractCard, logCard, sparkline } from '../widgets.js';
import { seatLabel } from '../cockpit.js';
import { arrange } from '../layout.js';

function ratio(g) { return g && num(g.max) > 0 ? num(g.current) / num(g.max) : 0; }
function level(r) { return r < 0.25 ? 'bad' : r < 0.5 ? 'warn' : ''; }

export default {
  id: 'foot',
  title: 'On Foot',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.2"/><path d="M12 8v6m0 0l-3 6m3-6l3 6M7.5 11l4.5-2 4.5 2"/></svg>',

  mount(root, ctx) {
    const help = linkHelp(ctx.go);
    const noActor = h('div', { class: 'card wait-card', hidden: true }, h('h2', { text: 'No character yet' }),
      h('p', { class: 'muted', text: 'The game is connected. Your vitals appear once your character has loaded into the ’verse.' }));

    const health = meter('Health'), oxygen = meter('Oxygen'), hunger = meter('Food'), thirst = meter('Water');
    const kv = (rows) => { const dl = h('dl', { class: 'kv' }); const out = {}; for (const [k, label] of rows) { out[k] = h('dd', { text: '–' }); dl.append(h('dt', { text: label }), out[k]); } return { dl, out }; };
    const body = kv([['temp', 'Body temperature'], ['heart', 'Heart rate'], ['drunk', 'Intoxication']]);
    const env = kv([['out', 'Outside temperature'], ['air', 'Air'], ['rad', 'Radiation'], ['grav', 'Gravity'], ['press', 'Pressure']]);
    const stateChips = h('div', { class: 'chips' });

    const balance = h('div', { class: 'big', text: '–' });
    const earned = h('span', { class: 'chip ok', text: '+0' }), spent = h('span', { class: 'chip bad', text: '-0' }), rate = h('span', { class: 'chip', text: '' });
    const spark = sparkline();
    const crumbs = h('div', { class: 'crumbs' });
    const placeChips = h('div', { class: 'chips' });
    const contract = contractCard();
    const pads = createPadPanel('foot');
    const log = logCard(12);

    const cols = [h('div', { class: 'c4 stack' }), h('div', { class: 'c4 stack' }), h('div', { class: 'c4 stack' })];
    const grid = h('div', { class: 'cols', hidden: true }, cols);
    // Every card can be moved or hidden; this is where each one starts.
    const lay = arrange('foot', grid, cols, [
      { id: 'vitals', title: 'Vitals', col: 0, el: h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Vitals'), stateChips, health.el, oxygen.el, hunger.el, thirst.el, body.dl) },
      { id: 'surroundings', title: 'Surroundings', col: 0, el: h('div', { class: 'card' }, h('h3', { text: 'Surroundings' }), env.dl) },
      { id: 'wallet', title: 'Wallet', col: 1, el: h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Wallet'), h('div', null, balance), h('div', { class: 'chips' }, earned, spent, rate), spark.el) },
      { id: 'location', title: 'Location', col: 1, el: h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Location'), crumbs, placeChips) },
      { id: 'contract', title: 'Contract', col: 1, el: contract.el },
      { id: 'pads', title: 'Buttons', col: 2, el: pads.el },
      { id: 'log', title: 'Session log', col: 2, el: log.el },
    ]);
    root.append(help.el, noActor, lay.bar, grid);


    let crumbSig = '';
    this.arrange = () => { if (grid.hidden) toast('The panels show once your character is in the game.'); else lay.toggle(); };
    this.onStatus = (s) => {
      help.update();
      log.update(s);
      const se = s && s.session;
      if (!se) return;
      setText(earned, '+' + fmt.money(se.earned));
      setText(spent, '-' + fmt.money(se.spent));
      const hours = se.playMs / 3600000;
      setText(rate, hours > 0.05 ? fmt.short((se.earned - se.spent) / hours) + ' per hour' : 'this session');
      spark.update(se.money);
    };
    this.onFrame = (f) => {
      const a = f && f.actor;
      const live = !!f && state.online;
      help.el.hidden = live;
      noActor.hidden = !live || !!a;
      grid.hidden = !live || !a;
      if (grid.hidden) lay.stop();
      if (!live) help.update();
      if (!live || !a) return;
      const v = a.vitals || {}, st = a.state || {}, e = a.environment || {};

      const hr = ratio(v.health);
      health.set(hr, v.health ? `${fmt.int(v.health.current)} / ${fmt.int(v.health.max)}` : '–', level(hr));
      const ox = ratio(v.oxygen);
      oxygen.set(ox, v.oxygen ? fmt.pct(ox) : '–', level(ox));
      const hu = ratio(v.hunger), th = ratio(v.thirst);
      hunger.set(hu, v.hunger ? fmt.pct(hu) : '–', level(hu));
      thirst.set(th, v.thirst ? fmt.pct(th) : '–', level(th));
      const bt = v.bodyTemperature ? num(v.bodyTemperature.current) : null;
      setText(body.out.temp, bt === null ? '–' : fmt.num(bt, 1) + ' °C');
      body.out.temp.className = bt !== null && (bt < 35 || bt > 39) ? 'bad-t' : bt !== null && (bt < 35.5 || bt > 38) ? 'warn-t' : '';
      setText(body.out.heart, v.heartRate ? Math.round(v.heartRate) + ' bpm' : '–');
      setText(body.out.drunk, num(v.intoxicationLevel) > 0 ? 'Level ' + v.intoxicationLevel : 'Sober');

      setText(env.out.out, fmt.num(e.externalTemperature, 1) + ' °C');
      env.out.out.className = num(e.externalTemperature) < -20 || num(e.externalTemperature) > 40 ? 'warn-t' : '';
      setText(env.out.air, e.breathableAtmosphere ? 'Breathable' : 'Not breathable');
      env.out.air.className = e.breathableAtmosphere ? 'ok-t' : 'warn-t';
      const rad = num(e.ambientRadiationRate);
      setText(env.out.rad, fmt.num(rad, 3));
      env.out.rad.className = rad >= 0.7 ? 'bad-t' : rad >= 0.3 ? 'warn-t' : '';
      setText(env.out.grav, fmt.num(v.gravity, 2) + ' G');
      setText(env.out.press, fmt.int(num(v.pressure) * 1013.25) + ' hPa');

      const loco = en(st.locomotion, 'ACTOR_LOCOMOTION_STATE_');
      const words = { ON_FOOT: 'On foot', EVA: 'EVA', SEATED: 'Seated' };
      const chips = [[words[loco] || '', loco === 'EVA' ? 'info' : '']];
      if (st.seatName) chips.push([seatLabel(st.seatName), '']);
      if (num(st.crimeStat) > 0) chips.push(['CrimeStat ' + st.crimeStat, 'bad']);
      const sig = JSON.stringify(chips);
      if (stateChips._sig !== sig) {
        stateChips._sig = sig;
        clear(stateChips);
        for (const [t, k] of chips) if (t) stateChips.append(h('span', { class: 'chip ' + k, text: t }));
      }

      setText(balance, fmt.money(num(st.uecBalance)));
      if (!balance.querySelector('small')) balance.append(h('small', { text: 'aUEC' }));

      const hier = ((st.location && st.location.hierarchy) || []).map((x) => x.displayName).filter(Boolean);
      const juris = st.location && st.location.jurisdiction && st.location.jurisdiction.displayName;
      const cs = hier.join('>') + '|' + juris + '|' + (st.location && st.location.armisticeZone);
      if (cs !== crumbSig) {
        crumbSig = cs;
        clear(crumbs);
        if (!hier.length) crumbs.append(h('span', { class: 'muted', text: 'Unknown' }));
        hier.forEach((n, i) => { if (i) crumbs.append(h('i', { text: '›' })); crumbs.append(h('span', { text: n })); });
        clear(placeChips);
        if (juris) placeChips.append(h('span', { class: 'chip', text: juris + ' law' }));
        placeChips.append(h('span', { class: 'chip ' + (st.location && st.location.armisticeZone ? 'ok' : 'warn'), text: st.location && st.location.armisticeZone ? 'Armistice zone' : 'No armistice' }));
      }
      contract.update(f);
      pads.onFrame(f);
    };
    this.onStatus(state.status);
    this.onFrame(state.frame);
  },
};
