// Org home: who the org is, the message for members, announcements, and what
// is waiting for the player.
import { h, confirmSheet, fmt } from '../core.js';
import { state, hubDo, emblem, nameOf } from '../hub.js';
import { tap, sync, sigOf, head, emptyBox, button, field, dialog, plural, agoText } from '../social/ui.js';
import { openPlayer } from '../social/player.js';
import { focusName, recruitChip } from './ui.js';

export function homeTab(env) {
  const top = h('div', { class: 'card' });
  const todo = h('div', { class: 'card', hidden: true });
  const posts = h('div', { class: 'card' });
  const el = h('div', { class: 'so-tab' }, h('div', { class: 'so-cols og-home' }, h('div', { class: 'stack' }, top, todo), h('div', { class: 'stack' }, posts)));

  function postForm(org, p) {
    const title = field('Title', { max: 80, value: p ? p.title : '' });
    const text = field('Text', { max: 2000, area: true, rows: 6, value: p ? p.text : '' });
    let pin = !!(p && p.pin);
    const sw = h('button', { type: 'button', class: 'switch' + (pin ? ' on' : ''), 'aria-label': 'Pin', onclick: () => { pin = !pin; sw.classList.toggle('on', pin); } });
    dialog({ title: p ? 'Edit announcement' : 'New announcement', ok: p ? 'Save' : 'Post', done: p ? 'Saved.' : 'Posted. Every member gets a notice.', wide: true,
      body: [title.el, text.el, h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Pin to the top' }), h('span', { text: 'Pinned announcements stay above the newer ones.' })), sw)],
      send: ({ fail }) => {
        if (!title.value) { fail('Give the announcement a title.'); return false; }
        return hubDo('org.post', { orgId: org.id, title: title.value, text: text.value, pin, ...(p ? { id: p.id } : {}) });
      } });
  }
  async function removePost(btn, org, p) {
    if (!(await confirmSheet('Remove this announcement?', `“${p.title}” is removed for everyone.`, 'Remove', true))) return;
    tap(btn, () => hubDo('org.unpost', { orgId: org.id, id: p.id }), 'Announcement removed.');
  }

  function refresh(org) {
    const my = org.my || { perms: {} };
    sync(top, sigOf(org.id, org.name, org.tag, org.color, org.about, org.focus, org.recruiting, org.motd, org.memberCount, my.rankName, my.roles, org.created), () => [
      h('div', { class: 'so-ph' }, emblem(org, 64), h('div', { class: 'grow' }, h('div', { class: 'so-ph-name', text: org.name }),
        h('div', { class: 'muted', text: `[${org.tag}] · ${plural(org.memberCount || 0, 'member')} · since ${fmt.day(org.created)}` }))),
      h('div', { class: 'chips so-gap' }, h('span', { class: 'chip', text: 'Your rank: ' + (my.rankName || '?') }), (my.roles || []).map((r) => h('span', { class: 'chip', text: r })),
        recruitChip(org.recruiting), (org.focus || []).map((f) => h('span', { class: 'chip acc', text: focusName(f) }))),
      org.motd ? h('p', { class: 'note so-gap so-wrap', text: org.motd }) : null,
      org.about ? h('p', { class: 'so-pre so-gap', text: org.about }) : h('p', { class: 'muted so-gap', text: 'No description yet.' }),
    ]);

    const now = Date.now();
    const next = (org.ops || []).filter((o) => o.start + o.minutes * 60000 > now)[0] || null;
    const unanswered = (org.ops || []).filter((o) => o.start > now && !o.my).length;
    const apps = my.perms.members ? (org.applications || []).length : 0;
    sync(todo, sigOf(org.id, next && [next.id, next.title, next.start, next.my], unanswered, apps, Math.floor(now / 60000)), () => {
      todo.hidden = !next && !apps;
      return [head('Coming up'),
        next ? h('button', { type: 'button', class: 'og-next', onclick: () => env.tab('ops', next.id) },
          h('div', { class: 'grow' }, h('b', { class: 'so-wrap', text: next.title }),
            h('div', { class: 'muted', text: `${fmt.dayTime(next.start)} · ${next.start > now ? 'in ' + fmt.span(next.start - now) : 'running now'}` })),
          h('span', { class: 'chip ' + (next.my ? (next.my.answer === 'yes' ? 'ok' : next.my.answer === 'no' ? 'off' : 'info') : 'warn'), text: next.my ? 'You said ' + next.my.answer : 'Not answered' })) : null,
        unanswered > 1 ? h('p', { class: 'muted', text: `${unanswered} planned operations are waiting for your answer.` }) : null,
        apps ? h('div', { class: 'so-actrow' }, button(plural(apps, 'application') + ' waiting', 'primary', () => env.tab('manage'), 'users')) : null];
    });

    const list = org.posts || [];
    sync(posts, sigOf(org.id, list, my.perms.announce, Math.floor(now / 60000)), () => [
      h('h3', null, 'Announcements', my.perms.announce ? h('span', { class: 'right' }, button('New', 'small', () => postForm(org, null), 'plus')) : null),
      list.length ? list.map((p) => h('div', { class: 'og-post' },
        h('div', { class: 'og-post-title so-wrap' }, p.pin ? h('span', { class: 'chip acc', text: 'Pinned' }) : null, h('span', { text: p.title })),
        p.text ? h('p', { class: 'so-pre sel', text: p.text }) : null,
        h('div', { class: 'og-post-foot' },
          h('button', { type: 'button', class: 'so-by', onclick: () => openPlayer(p.by) }, h('span', { text: `${nameOf(p.by)} · ${agoText(p.at)}` })),
          my.perms.announce ? [button('Edit', 'ghost small', () => postForm(org, p)), button('Remove', 'ghost small danger', (b) => removePost(b, org, p))] : null)))
        : emptyBox('', my.perms.announce ? 'Nothing announced yet. Post the first one.' : 'Nothing announced yet.'),
    ]);
  }
  return { el, refresh };
}
