// Headphone profiles on the Devices page: "My headphones" (the ones you own or want: search the whole AutoEq list, tick, pick
// the measurement), and for each device what it gets (nothing, my headphones, or the whole list) and a button to send it now.
// A sync sends it too. Logic: headphones.js; the device's side: bootleg-pod Settings → Headphones.
import { customModels } from '/lib/eq.js';
import { loadCatalog, search, selectionDoc, docBytes, describe, KINDS } from '/lib/headphones.js';

const MODES = { off: 'Nothing', mine: 'My headphones', all: 'The whole list' };
const mb = n => (n / 1048576).toFixed(1) + ' MB';

export function initHeadphones({ h, store, toast, invoke }) {
  const mine = () => ({ ids: [], variants: {}, ...store.get('headphones.mine', {}) });
  const saveMine = m => store.set('headphones.mine', m);
  const modes = () => store.get('devices.eq', {});
  const modeOf = m => modes()[m.id] || 'off';
  let cat = null, byId = new Map(), query = '', kind = '', onChange = () => {};
  loadCatalog().then(c => { cat = c; byId = new Map((c?.models || []).map(m => [m.id, m])); fill(); onChange(); });

  // ---- My headphones ----
  const box = h('details', { class: 'lib-card dv-hp' });
  const list = h('div', { class: 'dv-hp-list' }), chosen = h('div', { class: 'dv-hp-chosen' });
  const input = h('input', { type: 'search', placeholder: 'Search headphones: “hd 600”, “airpods pro”, “wh1000xm4”', 'aria-label': 'Search headphones', oninput: e => { query = e.target.value; fillList(); } });
  const kinds = h('select', { 'aria-label': 'Kind', onchange: e => { kind = e.target.value; fillList(); } }, h('option', { value: '' }, 'All kinds'), ...Object.entries(KINDS).map(([k, l]) => h('option', { value: k }, l)));

  function toggle(id) {
    const m = mine(), at = m.ids.indexOf(id);
    if (at < 0) m.ids.push(id); else { m.ids.splice(at, 1); delete m.variants[id]; }
    saveMine(m); fill(); onChange();
  }
  function fillChosen() {
    const m = mine(), models = m.ids.map(id => byId.get(id)).filter(Boolean);
    chosen.replaceChildren(models.length ? h('div', {}, ...models.sort((a, b) => a.name.localeCompare(b.name)).map(x => h('div', { class: 'srow' },
      h('span', {}, h('b', {}, x.name), h('small', {}, `${KINDS[x.kind] || x.kind} · ${describe(x, m.variants[x.id])}`)),
      x.variants.length > 1 ? h('select', { 'aria-label': `Measurement for ${x.name}`, title: 'Which measurement the correction comes from', onchange: e => { const q = mine(); q.variants[x.id] = +e.target.value; saveMine(q); fillChosen(); onChange(); } },
        ...x.variants.map((v, i) => h('option', { value: i, selected: i === (m.variants[x.id] | 0) }, `${v.src}${v.rig ? ` (${v.rig})` : ''}`))) : '',
      h('button', { class: 'link small', onclick: () => toggle(x.id) }, 'Remove'))))
      : h('div', { class: 'muted small' }, 'None yet. Search above and tick the headphones you own or want; send them to a device below, in its card.'));
  }
  function fillList() {
    if (!cat) { list.replaceChildren(h('div', { class: 'muted small' }, 'Loading the list…')); return; }
    const m = new Set(mine().ids), pool = kind ? cat.models.filter(x => x.kind === kind) : cat.models;
    if (!query.trim()) { list.replaceChildren(h('div', { class: 'muted small' }, `${cat.models.length.toLocaleString()} profiles from ${cat.source.name} (${cat.source.license}, ${cat.source.date}). Type a name to search.`)); return; }
    const found = search(pool, query), shown = found.slice(0, 40);
    list.replaceChildren(...shown.map(x => h('label', { class: 'srow' }, h('span', {}, h('b', {}, x.name), h('small', {}, `${KINDS[x.kind] || x.kind} · ${describe(x)}`)), h('input', { type: 'checkbox', checked: m.has(x.id), onchange: () => toggle(x.id) }))),
      found.length > shown.length ? h('div', { class: 'muted small' }, `${found.length - shown.length} more: type more of the name.`) : found.length ? '' : h('div', { class: 'muted small' }, 'Nothing found.'));
  }
  function fill() { fillChosen(); fillList(); box.querySelector('summary b').textContent = `Headphone profiles · ${mine().ids.length} chosen`; }
  box.append(h('summary', {}, h('b', {}, 'Headphone profiles · 0 chosen'), h('span', { class: 'muted small' }, '  corrections that make headphones sound closer to a neutral target, for the devices below')),
    h('div', { class: 'small muted' }, 'From the AutoEq project, built on measurements by oratory1990, crinacle, Rtings and others. A device with a profile selected applies it on top of its own equalizer, and picks it by itself when the headphones’ name is one it knows.'),
    h('div', { class: 'lib-head' }, input, kinds), list, h('h4', {}, 'My headphones'), chosen);
  fill();

  // ---- for each device ----
  // what a device is sent of "My headphones" can differ by device (several profiles of the same headphones: which one each gets)
  let resolve = null;
  const mineFor = m => resolve ? resolve(m, mine()) : mine();
  const custom = () => customModels(store.get('eq.profiles', []));      // the EQ profiles made in the Devices page go with every list (format §2a)
  const bytesFor = (mode, m) => !cat ? 0 : docBytes(selectionDoc(cat, mode, mineFor(m), custom()));
  async function send(m, quiet = false) {
    const mode = modeOf(m);
    if (mode === 'off') return 0;
    if (!cat) throw new Error('the headphone list isn’t loaded');
    const doc = selectionDoc(cat, mode, mineFor(m), custom());
    if (mode === 'mine' && !doc.models.length) { if (!quiet) toast('Choose some headphones first (Headphone profiles, above)', true); return 0; }
    if (docBytes(doc) > 3 << 20) throw new Error('the list is too big to send in one piece');
    const n = await invoke('device_write_eq', { volume: m.volume, doc });
    if (!quiet) toast(`${m.name}: ${n.toLocaleString()} headphone profile${n === 1 ? '' : 's'} sent`);
    return n;
  }
  function deviceRow(m, row, repaint) {
    const mode = modeOf(m), n = mineFor(m).ids.length;
    const sel = h('select', { 'aria-label': 'Headphone profiles for this device', onchange: e => { const x = modes(); x[m.id] = e.target.value; store.set('devices.eq', x); repaint(); } },
      ...Object.entries(MODES).map(([k, l]) => h('option', { value: k, selected: k === mode }, k === 'mine' ? `${l} (${n})` : k === 'all' && cat ? `${l} (${cat.models.length.toLocaleString()}, ${mb(bytesFor('all', m))})` : l)));
    const btn = h('button', { class: 'btn', disabled: mode === 'off', onclick: async e => { const b = e.currentTarget; b.disabled = true; try { await send(m); } catch (err) { toast(`${m.name}: ${err.message || err}`, true); } b.disabled = false; } }, 'Send now');
    return row('Headphone profiles', 'The corrections this device can apply to your headphones (Settings → Headphones on it). Sent with every sync, or now. The whole list is a few MB and needs a player with room for it.', h('span', { class: 'dv-pls' }, sel, btn));
  }
  // a model by id (null until the catalog is in), and "My headphones" gaining one with its measurement: a device made of a profile syncs like one ticked here
  const model = id => byId.get(id) || null;
  const choose = (id, variant = null) => { const m = mine(); if (!m.ids.includes(id)) m.ids.push(id); if (variant != null) m.variants[id] = variant; saveMine(m); fill(); };
  return { panel: box, deviceRow, send, modeOf, mine, setResolver: f => { resolve = f; }, model, choose, models: () => cat?.models || [], onChange: f => { onChange = f; } };
}
