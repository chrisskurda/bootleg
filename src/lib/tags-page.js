// The Tags page: find music by what it is, and build playlists from it. Every recording in the library — composed stem sets,
// imported or ripped tracks, a cloud server's songs — carries tags from two layers (what its source says; what you added), read
// through one vocabulary (taxonomy.js). Pick tags on the left (click once to require one, again to leave it out), narrow with
// words, then play the result, save it as a playlist, tag it in bulk, or ask for more like one of its recordings.
import { TagIndex, FACETS, OTHER } from './taxonomy.js';
import { shownTags, keepLove } from './love-merge.js';
import { writeTags, tagHome } from './tags-sync.js';

const FACET_TITLE = { genre: 'Genre', style: 'Style', mood: 'Mood', era: 'Era', feature: 'Feature', form: 'Form', feel: 'Feel', [OTHER]: 'Mine' };
const PAGE = 200, CHIPS = 40;

export function initTagsPage({ root, h, lib, notes, vocab, keyOf, play, enqueue, toast, plural, getPlugin, sessionOf, onTagged = () => {} }) {
  const st = { sel: new Map(), text: '', any: false, untagged: false, like: null, picked: new Set(), shown: PAGE, find: '', sort: 'library', open: new Set(['genre', 'style', 'mood']) };
  let index = null, built = '', notesVer = 0, mine = new Map(), live = false, timer = 0, busy = null;

  const items = () => [...lib.visibleTracks, ...lib.visibleRenders];
  async function ensure() {
    const sig = `${lib.ver}|${notesVer}|${vocab.vocab.size}|${vocab.at}`;
    if (index && sig === built) return index;
    if (busy) return busy;
    return (busy = (async () => {
      mine = new Map((await notes.b.all()).filter(x => x.key.startsWith('t:')).map(x => [x.value.key, shownTags(x.value.tags)]));
      index = new TagIndex({ items: items(), keyOf, mine, vocab: vocab.vocab }); built = sig; return index;
    })().finally(() => { busy = null; }));
  }
  const later = () => { if (!live) return; clearTimeout(timer); timer = setTimeout(() => render(), 250); };
  notes.addEventListener('change', e => { if (e.detail !== 'playlist') { notesVer++; later(); } });
  lib.addEventListener('change', later); vocab.addEventListener('change', () => { notesVer++; later(); });

  const names = () => [...st.sel].filter(([, v]) => v === 'in').map(([n]) => n), outs = () => [...st.sel].filter(([, v]) => v === 'out').map(([n]) => n);
  const cycle = name => { const v = st.sel.get(name); if (!v) st.sel.set(name, 'in'); else if (v === 'in') st.sel.set(name, 'out'); else st.sel.delete(name); st.shown = PAGE; st.like = null; render(); };
  const direct = (e) => [...e.tags].filter(([, f]) => !f.implied);

  function results(ix) {
    if (st.like) return ix.related(st.like, { limit: 100 }).map(r => ({ ...r.entry, score: r.score, shared: r.shared }));
    const q = { text: st.text, untagged: st.untagged }; if (st.any) q.any = names(); else q.all = names(); q.none = outs();
    let r = ix.query(q);
    if (st.sort === 'title') r = [...r].sort((a, b) => (a.item.title || '').localeCompare(b.item.title || '', undefined, { numeric: true, sensitivity: 'base' }));
    else if (st.sort === 'artist') r = [...r].sort((a, b) => (a.item.artist || '').localeCompare(b.item.artist || '', undefined, { sensitivity: 'base' }) || (a.item.title || '').localeCompare(b.item.title || ''));
    return r;
  }

  function chip(ix, name, n) {
    const v = st.sel.get(name), mark = v === 'in' ? '✓ ' : v === 'out' ? '✕ ' : '';
    return h('button', { class: 'chip tagpick' + (v ? ' ' + v : ''), title: (ix.vocab.about(name) || name) + (v === 'in' ? ' — required (click: leave out)' : v === 'out' ? ' — left out (click: clear)' : ' — click to require'), onclick: () => cycle(name) }, `${mark}${name} `, h('span', { class: 'n' }, String(n)));
  }
  function facets(ix, entries) {
    const counts = ix.facetCounts(entries), f = st.find.trim().toLowerCase(), out = [];
    for (const facet of [...FACETS, ...Object.keys(counts).filter(k => !FACETS.includes(k) && k !== OTHER), OTHER]) {
      let list = counts[facet] || []; if (f) list = list.filter(([n]) => n.includes(f) || (ix.vocab.about(n) || '').toLowerCase().includes(f));
      // a chosen tag stays visible even when nothing in the result has it any more
      const chosen = [...st.sel.keys()].filter(n => ix.vocab.facetOf(n) === facet && !list.some(([m]) => m === n)).map(n => [n, 0]);
      list = [...chosen, ...list]; if (!list.length) continue;
      const open = st.open.has(facet) || !!f || list.some(([n]) => st.sel.has(n)), more = list.length > CHIPS && !st.open.has(facet + ':all') && !f;
      out.push(h('details', { class: 'tagfacet', open: open || null, ontoggle: e => { if (e.target.open) st.open.add(facet); else st.open.delete(facet); } },
        h('summary', {}, FACET_TITLE[facet] || facet, h('span', { class: 'muted' }, ` ${list.length}`)),
        h('div', { class: 'chips' }, ...(more ? list.slice(0, CHIPS) : list).map(([n, c]) => chip(ix, n, c)),
          more ? h('button', { class: 'chip', onclick: () => { st.open.add(facet + ':all'); render(); } }, `+ ${list.length - CHIPS} more`) : null)));
    }
    return out.length ? out : [h('div', { class: 'muted small' }, entries.length ? 'No tags match.' : 'Nothing to show.')];
  }

  function row(ix, e, i) {
    const it = e.item, k = e.key, tags = direct(e), isRender = it.kind === 'render';
    return h('div', { class: 'tagrow' + (st.picked.has(k) ? ' on' : '') },
      h('input', { type: 'checkbox', checked: st.picked.has(k) || null, 'aria-label': 'Select', onchange: ev => { ev.target.checked ? st.picked.add(k) : st.picked.delete(k); paintBar(); ev.target.closest('.tagrow').classList.toggle('on', ev.target.checked); } }),
      h('div', { class: 'tagmain' },
        h('div', { class: 'tagtitle' }, it.title || '(untitled)', isRender ? h('span', { class: 'chip src' }, 'stem set') : null, e.score != null ? h('span', { class: 'chip src', title: 'Shared: ' + e.shared.join(', ') }, `${Math.round(e.score * 100)}% alike`) : null),
        h('div', { class: 'muted small' }, [it.artist, it.album].filter(Boolean).join(' — ')),
        h('div', { class: 'chips' }, ...tags.slice(0, 12).map(([n, f]) => h('button', { class: 'chip tag' + (f.mine && !f.src ? ' mine' : ''), title: f.mine && f.src ? 'From its source, and yours' : f.mine ? 'Yours' : 'From its source', onclick: () => { st.sel.set(n, 'in'); st.like = null; st.shown = PAGE; render(); } }, n)),
          tags.length > 12 ? h('span', { class: 'muted small' }, `+${tags.length - 12}`) : null, !tags.length ? h('span', { class: 'muted small' }, 'no tags yet') : null)),
      h('span', { class: 'acts' },
        h('button', { class: 'mini', title: 'Play', onclick: () => play([it], 0) }, '▶'),
        h('button', { class: 'mini', title: 'Add to the queue', onclick: () => { enqueue([it]); toast('Queued'); } }, '＋'),
        h('button', { class: 'mini', title: 'Music like this', onclick: () => { st.like = k; st.picked.clear(); render(); } }, '≈')));
  }

  let barEl = null, rowsOf = [];
  const pickedItems = () => rowsOf.filter(e => st.picked.has(e.key));
  function paintBar() {
    if (!barEl) return; const n = st.picked.size, shownN = rowsOf.length;
    barEl.querySelector('.pickinfo').textContent = n ? `${n} selected` : `${shownN} shown`;
    barEl.querySelectorAll('[data-needs-pick]').forEach(b => { b.disabled = !n; });
  }
  const targets = () => (st.picked.size ? pickedItems() : rowsOf).map(e => e.item);

  async function bulk(add, word) {
    const ix = await ensure(), name = vocab.vocab.canon(word); if (!name) { toast('Type a tag first', true); return; }
    const es = pickedItems(); if (!es.length) return; let done = 0, kept = [];
    for (const e of es) {
      const key = e.key, rec = await notes.get(key), have = shownTags(rec.tags).map(w => vocab.vocab.canon(w)), eff = ix.tagsOf(key).get(name);
      if (add) { if (!have.includes(name)) { await notes.setTags(key, keepLove([...shownTags(rec.tags), name], rec)); done++; } continue; }
      if (have.includes(name)) { await notes.setTags(key, keepLove(shownTags(rec.tags).filter(w => vocab.vocab.canon(w) !== name), rec)); done++; }
      if (eff?.src && tagHome(e.item, getPlugin)) {        // its server keeps it: the whole list is set again without it
        try { const list = (e.item.manifest?.tags || []).filter(t => t !== name); await writeTags({ item: e.item, tags: list, getPlugin, sessionOf }); done++; } catch (err) { toast(String(err.message || err), true); }
      } else if (eff?.src) kept.push(e.item.title);
    }
    notesVer++; onTagged(); await render();
    toast(add ? `Tagged ${plural ? plural(done, 'recording') : done + ' recordings'} “${name}”` : done ? `Removed “${name}” from ${done}` : 'Nothing to remove');
    if (!add && kept.length) toast(`“${name}” comes from the source of ${kept.length} recording${kept.length > 1 ? 's' : ''} and stays there`, true);
  }

  async function render() {
    if (!live) return; const ix = await ensure(), res = results(ix); rowsOf = res.slice(0, st.shown);
    const searching = st.like != null, likeEntry = searching ? ix.byKey.get(st.like) : null;
    for (const k of [...st.picked]) if (!ix.byKey.has(k)) st.picked.delete(k);
    const opts = () => ix.vocab.size ? [...ix.vocab.tags.keys()] : [...ix.byTag.keys()];
    const dl = h('datalist', { id: 'tagnames' }, ...[...new Set([...opts(), ...ix.byTag.keys()])].sort().slice(0, 600).map(n => h('option', { value: n })));
    const tagIn = h('input', { class: 'tagin', list: 'tagnames', placeholder: 'tag…', 'aria-label': 'Tag to add or remove', onkeydown: e => { if (e.key === 'Enter') bulk(true, tagIn.value).then(() => { tagIn.value = ''; }); } });
    const plName = h('input', { class: 'tagin', placeholder: 'Playlist name', value: st.plName || '', oninput: e => { st.plName = e.target.value; } });
    barEl = h('div', { class: 'tagbar' },
      h('span', { class: 'pickinfo muted' }, ''),
      h('button', { class: 'btn', onclick: () => { const ts = targets(); if (ts.length) play(ts, 0); } }, '▶ Play'),
      h('button', { class: 'btn', onclick: () => { const ts = targets(); enqueue(ts); toast(`Queued ${ts.length}`); } }, 'Queue'),
      plName, h('button', { class: 'btn', title: 'Save the selected (or every one shown) as a playlist', onclick: async () => { const es = st.picked.size ? pickedItems() : res; if (!es.length) { toast('Nothing to save', true); return; } await notes.savePlaylist({ name: (st.plName || '').trim() || 'Tagged ' + new Date().toLocaleDateString(), items: es.map(e => e.key) }); toast(`Saved a playlist of ${es.length}`); } }, 'Save as playlist'),
      tagIn, h('button', { class: 'btn', 'data-needs-pick': '', onclick: () => bulk(true, tagIn.value) }, 'Tag selected'), h('button', { class: 'btn', 'data-needs-pick': '', onclick: () => bulk(false, tagIn.value) }, 'Untag'));
    const chosen = [...st.sel].map(([n, v]) => h('button', { class: 'chip tagpick ' + v, onclick: () => cycle(n) }, `${v === 'in' ? '' : 'not '}${n} ✕`));
    root.replaceChildren(h('div', { class: 'tagspage' },
      h('div', { class: 'tagside' },
        h('input', { class: 'tagin wide', type: 'search', placeholder: 'Find a tag…', value: st.find, oninput: e => { st.find = e.target.value; clearTimeout(timer); timer = setTimeout(render, 150); } }),
        h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: st.any || null, onchange: e => { st.any = e.target.checked; render(); } }), ' Any of the chosen (not all)'),
        h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: st.untagged || null, onchange: e => { st.untagged = e.target.checked; render(); } }), ' Only recordings with no tags'),
        ...facets(ix, searching ? ix.items : res), dl),
      h('div', { class: 'tagmainpane' },
        h('div', { class: 'tagtop' },
          h('input', { class: 'tagin wide', type: 'search', placeholder: 'Words in the title, artist or album…', value: st.text, oninput: e => { st.text = e.target.value; st.shown = PAGE; clearTimeout(timer); timer = setTimeout(render, 200); } }),
          h('select', { 'aria-label': 'Order', onchange: e => { st.sort = e.target.value; render(); } }, ...[['library', 'Library order'], ['title', 'Title'], ['artist', 'Artist']].map(([v, l]) => h('option', { value: v, selected: v === st.sort || null }, l)))),
        searching ? h('div', { class: 'tagnote' }, h('b', {}, `Music like “${likeEntry?.item.title || ''}”`), ' — ranked by shared tags, rarer ones counting more. ', h('button', { class: 'btn', onclick: () => { st.like = null; render(); } }, 'Back to the search')) : null,
        chosen.length ? h('div', { class: 'chips' }, ...chosen, h('button', { class: 'chip', onclick: () => { st.sel.clear(); render(); } }, 'Clear')) : null,
        h('div', { class: 'muted small tagcount' }, `${res.length.toLocaleString()} of ${ix.size.toLocaleString()} recordings${ix.vocab.size ? '' : ' — no tag dictionary yet (connect a stem server for names, aliases and related tags)'}`),
        barEl,
        h('div', { class: 'taglist' }, ...rowsOf.map((e, i) => row(ix, e, i)), !res.length ? h('div', { class: 'muted pad' }, searching ? 'Nothing shares tags with it yet.' : ix.size ? 'Nothing matches.' : 'The library is empty.') : null,
          res.length > rowsOf.length ? h('button', { class: 'btn', onclick: () => { st.shown += PAGE; render(); } }, `Show ${Math.min(PAGE, res.length - rowsOf.length)} more`) : null))));
    paintBar();
  }

  return {
    /** The page was opened. */
    show() { live = true; vocab.refresh().catch(() => {}); return render(); },
    hide() { live = false; },
    /** Open the page on one recording's relatives (from a track or stem set elsewhere in the app). */
    like(key) { st.like = key; st.picked.clear(); return render(); },
    /** Open the page with one tag chosen. */
    with(tag) { st.sel = new Map([[tag, 'in']]); st.like = null; st.text = ''; return render(); },
    state: st,
  };
}
