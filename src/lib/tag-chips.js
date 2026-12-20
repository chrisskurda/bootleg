// Tag chips for other views: a recording's tags with a way to add and remove them (Now playing), and the commonest tags of a
// group of recordings (an album, a playlist). Clicking a tag opens the Tags page on it.
import { addTag, removeTag } from './tag-ops.js';

let uid = 0;

/** The tags of one recording, to read and change. `ctx`: what tag-ops needs · `open(tag)`: show the Tags page on a tag · `changed()` after a change. */
export function tagEditor({ h, item, key, catalog, vocab, ctx, open = () => {}, toast = () => {}, changed = () => {} }) {
  const box = h('div', { class: 'tagedit' }), list = `tagedit-${++uid}`;
  const input = h('input', { class: 'tagin', list, placeholder: 'add a tag…', 'aria-label': 'Add a tag', onkeydown: e => { if (e.key === 'Enter' && input.value.trim()) add(); } });
  const names = h('datalist', { id: list });
  async function add() { const r = await addTag(ctx, [item], input.value); if (!r.name) return; input.value = ''; await catalog.ready(); await paint(); changed(); if (!r.changed) toast(`“${r.name}” is already a tag`); }
  async function drop(name) {
    const r = await removeTag(ctx, [item], name); await catalog.ready(); await paint(); changed();
    if (r.stays.length) toast(`“${name}” comes from this recording’s source and stays there`, true); if (r.failed.length) toast(r.failed[0], true);
  }
  async function paint() {
    const ix = await catalog.ready(), eff = ix.tagsOf(key), direct = [...eff].filter(([, f]) => !f.implied);
    names.replaceChildren(...[...new Set([...vocab.vocab.tags.keys(), ...ix.byTag.keys()])].sort().slice(0, 600).map(n => h('option', { value: n })));
    box.replaceChildren(h('div', { class: 'chips' },
      ...direct.map(([n, f]) => h('span', { class: 'chip tag taggy' + (f.mine && !f.src ? ' mine' : '') },
        h('button', { class: 'tagname', title: (f.src && f.mine ? 'From its source, and yours' : f.mine ? 'Yours' : 'From its source') + ' — find more with this tag', onclick: () => open(n) }, n),
        h('button', { class: 'tagx', title: 'Remove', 'aria-label': `Remove ${n}`, onclick: () => drop(n) }, '×'))),
      input, names));
  }
  paint().catch(() => {});
  return box;
}

/** The commonest tags among `items`, as chips that open the Tags page. Fills in when the index is ready. */
export function tagSummary({ h, catalog, items, keyOf, open = () => {}, limit = 8, label = 'Tags' }) {
  const box = h('div', { class: 'tagsummary' });
  catalog.ready().then(ix => {
    const count = new Map();
    for (const it of items) for (const [n, f] of ix.tagsOf(keyOf(it))) if (!f.implied) count.set(n, (count.get(n) || 0) + 1);
    const top = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
    if (!top.length) return;
    box.replaceChildren(h('span', { class: 'muted small' }, label + ' '), ...top.map(([n, c]) => h('button', { class: 'chip tag', title: `${c} of ${items.length} — find more`, onclick: () => open(n) }, n)));
  }).catch(() => {});
  return box;
}
