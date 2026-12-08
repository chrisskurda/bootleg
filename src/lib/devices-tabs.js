// The Devices page, tabbed: a row of device types, then for the type its setup tab and one tab per device. One page per
// device however it is reached (docs/PLAN.md, Devices redesign). Drawing only: the data comes from devices-model.js and the
// sync logic, cards and forms from devices-ui.js, which hands them over in `parts`. Desktop app only, like the page it grows from.
import { TYPES, KINDS, statusOf, spaceParts, likelyPlayer } from '/lib/devices-model.js';
import { SUPPORT_LABEL, matchProfile } from '/lib/device-profiles.js';

export function initDeviceTabs({ h, store, root }) {
  const saved = () => store.get('devices.tabs', {});
  let top = saved().top || 'players', sub = saved().sub || 'home';
  const remember = () => store.set('devices.tabs', { top, sub });
  const go = (t, s) => { top = t; sub = s; remember(); root.dispatchEvent(new CustomEvent('devices-tab')); };

  // arrow keys move between the tabs of a row (the tablist pattern)
  const keys = e => {
    const tabs = [...e.currentTarget.querySelectorAll('[role=tab]')], at = tabs.indexOf(document.activeElement);
    if (at < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); const to = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (at + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[to].focus(); tabs[to].click();
  };
  const dot = k => h('span', { class: 'dt-dot ' + k, 'aria-hidden': 'true' });
  const space = p => {
    const s = spaceParts(p); if (!s) return '';
    return h('div', { class: 'dv-space', title: `${p.free} bytes free` }, h('i', { class: 'other', style: `width:${s.other}%` }), h('i', { class: 'ours', style: `width:${s.ours}%` }));
  };

  function card(p, parts) {
    const s = statusOf(p), { human, ago } = parts;
    return h('button', { class: 'dt-card', onclick: () => go('players', p.key) },
      h('div', { class: 'dt-row' }, dot(s.dot), h('b', { class: 'grow' }, p.name), p.lastSeen ? h('span', { class: 'muted small' }, ago(p.lastSeen)) : ''),
      h('div', { class: 'muted small' }, s.text, p.linked ? ' · paired' : ' · storage only'),
      p.outputs?.length ? h('div', { class: 'dt-chips' }, h('span', { class: 'chip' }, 'Also an output')) : '',
      p.storage.length ? h('div', { class: 'dt-chips' }, ...p.storage.slice(0, 3).map(m => h('span', { class: 'chip' }, m.name || m.label)), p.storage.length > 3 ? h('span', { class: 'chip' }, `+${p.storage.length - 3}`) : '') : '',
      space(p), p.total ? h('div', { class: 'dt-row muted small' }, h('span', { class: 'grow' }, `${human(p.total - p.free)} of ${human(p.total)}`), p.pending ? h('span', {}, `${p.pending} waiting`) : '') : '',
      p.error ? h('div', { class: 'err small' }, p.error) : '');
  }

  function nearbyRow(f, parts) {
    const pl = parts.players, { pairing } = pl.data(), usb = f.addrs[0]?.startsWith('usb:');
    return h('div', { class: 'player-row' }, h('b', {}, f.name), h('span', { class: 'muted small' }, usb ? ' USB cable' : ` ${f.addrs[0] || 'looking up the address…'}`), h('span', { class: 'grow' }),
      pairing?.id === f.id ? h('span', { class: 'paircode' }, pairing.code ? `Code ${pairing.code}: check the device shows the same, then press A or tap Pair on it` : 'Pairing…')
        : h('button', { class: 'btn primary', disabled: !!pairing || !f.addrs.length, onclick: () => pl.pair(f) }, 'Pair'));
  }

  function home(model, parts) {
    const { looking } = parts.players.data();
    return h('div', { class: 'dt-page' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Pair & sync'), h('button', { class: 'btn', disabled: looking || parts.loading, onclick: () => { parts.players.look(); parts.refresh(); } }, looking || parts.loading ? 'Looking…' : 'Look again'),
        h('button', { class: 'btn', title: 'Pair a folder that isn’t listed (a player mounted somewhere else)', onclick: parts.addFolder }, 'Add a folder…')),
      h('div', { class: 'muted small' }, 'bootleg only ever replaces or removes files it put on a device itself (it keeps a list in a hidden .bootleg folder there). Your own files are never touched.'),
      model.players.length ? h('div', { class: 'dt-grid' }, ...model.players.map(p => card(p, parts)))
        : h('div', { class: 'empty' }, h('b', {}, 'No players yet.'), h('br'), 'Connect a player or its storage (an SD card or a USB drive), or turn on Pair with bootleg on a device on this network.'),
      model.nearby.length ? h('div', { class: 'lib-card' }, h('b', {}, 'Players on this network'), h('div', { class: 'muted small' }, 'Pairing shows a code on both screens and needs a press or tap on the player.'), ...model.nearby.map(f => nearbyRow(f, parts))) : '',
      model.loose.length ? h('div', {}, h('h3', {}, 'Storage not paired'), ...model.loose.map(m => parts.looseCard(m))) : '',
      model.away.length ? h('div', {}, h('h3', {}, 'Paired, not connected'), ...model.away.map(k => h('div', { class: 'srow' }, h('span', {}, h('b', {}, k.name), h('small', {}, `Last seen ${new Date(k.lastSeen).toLocaleString()}${k.player ? ` in ${k.player}` : ''} at ${k.volume}`)), h('button', { class: 'link', onclick: () => parts.forgetKnown(k.id) }, 'forget')))) : '',
      parts.advanced());
  }

  function player(p, parts) {
    const pl = parts.players, d = pl.data(), s = statusOf(p), row = p.linked && d.rows.find(r => r.id === p.id), info = row?.info || {};
    const prof = p.linked ? matchProfile(d.profiles, info) : null;
    const names = p.storage.map(m => m.name || m.label);
    return h('div', { class: 'dt-page' },
      h('div', { class: 'dt-head' },
        h('div', { class: 'grow' }, h('h3', {}, p.name), h('div', { class: 'dt-row muted small' }, dot(s.dot), h('span', {}, s.text), p.linked ? h('span', { class: 'chip' }, 'paired') : h('span', { class: 'chip' }, 'storage only'),
          prof ? h('span', { class: 'chip' }, SUPPORT_LABEL[prof.support] || prof.support) : '', prof ? h('span', {}, `Profile: ${prof.name}`) : '')),
        p.linked ? h('button', { class: 'btn', onclick: async () => { await pl.forget(p.id, p.name); go('players', 'home'); } }, 'Forget') : ''),
      p.linked ? pl.detail(p.linked, row, names) : '',
      alsoOutput(p, parts),
      ...p.storage.map(m => parts.pairedCard(m)),
      p.linked && !p.storage.length ? h('div', { class: 'muted small' }, 'No synced storage yet. Its storage appears here, with Sync, when it is connected.') : '');
  }


  // ---- the crossover: one device, both roles, one page ----
  // on a player: is it also something you listen through?
  function alsoOutput(p, parts) {
    const mine = parts.outputs.outputs.filter(o => o.playerKey === p.key);
    if (mine.length) return h('div', { class: 'lib-card' }, h('b', {}, 'Also an output'), ...mine.map(o => h('div', { class: 'dt-row' }, dot(o.connected ? 'ok' : 'off'), h('span', { class: 'grow' }, `${o.name} · ${KINDS[o.kind] || o.kind} · ${o.connected ? 'connected' : 'not connected'}`), h('button', { class: 'link', onclick: () => go('outputs', 'out:' + o.id) }, 'Open its output page'))));
    return h('div', { class: 'lib-card' }, h('div', { class: 'dt-row' }, h('span', { class: 'grow' }, h('b', {}, 'Also an output?'), h('div', { class: 'muted small' }, 'A speaker or headphones with a card or its own player: give it an output role to pick its sound (EQ) and see when it is connected, on this same page.')),
      h('button', { class: 'btn', onclick: () => { parts.addOutput({ name: p.name, kind: 'speaker', via: 'system', match: p.name, playerKey: p.key }); go('outputs', 'home'); } }, 'Use as an output')));
  }

  function outputCard(o, parts) {
    const pl = o.playerKey && parts.model.players.find(p => p.key === o.playerKey);
    return h('button', { class: 'dt-card', onclick: () => go('outputs', 'out:' + o.id) },
      h('div', { class: 'dt-row' }, dot(o.current ? 'ok' : o.connected ? 'ok' : 'off'), h('b', { class: 'grow' }, o.name), h('span', { class: 'muted small' }, KINDS[o.kind] || o.kind)),
      h('div', { class: 'muted small' }, o.via === 'cast' ? 'Over the network (cast)' : 'Through this computer', ' · ', o.current ? 'playing now' : o.connected ? 'connected' : 'not connected'),
      pl ? h('div', { class: 'dt-chips' }, h('span', { class: 'chip' }, 'Also a player')) : '');
  }

  function outputsHome(parts) {
    const { outputs, detected } = parts.outputs, draft = form;
    return h('div', { class: 'dt-page' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Your headphones & speakers'), h('button', { class: 'btn', onclick: parts.rescan }, 'Look again')),
      h('div', { class: 'muted small' }, 'Name what you listen on. bootleg tells which one is playing from the name the system gives it (Bluetooth, USB, the computer’s speakers) or from a cast target. EQ for each comes with its own profile.'),
      outputs.length ? h('div', { class: 'dt-grid' }, ...outputs.map(o => outputCard(o, parts))) : h('div', { class: 'empty' }, h('b', {}, 'No outputs yet.'), h('br'), 'Add the headphones or speaker you are using now from what is detected below.'),
      detected.length ? h('div', { class: 'lib-card' }, h('b', {}, 'Detected now'), ...detected.map(d => h('div', { class: 'player-row' }, h('b', {}, d.name), h('span', { class: 'muted small' }, d.via === 'cast' ? ' cast target' : ' the output in use'), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => { form = { name: d.name, kind: d.via === 'cast' ? 'speaker' : 'headphones', via: d.via, match: d.match, playerKey: likelyPlayer(d.name, parts.model.players)?.key || '' }; parts.repaint(); } }, 'Add…')))) : '',
      draft ? outputForm(draft, parts) : h('div', {}, h('button', { class: 'btn', onclick: () => { form = { name: '', kind: 'headphones', via: 'system', match: '', playerKey: '' }; parts.repaint(); } }, 'Add by hand…')),
      h('div', { class: 'lib-card' }, h('b', {}, 'Headphone profiles'), h('div', { class: 'muted small' }, 'The AutoEq list and the ones you chose. Sent to players with a sync.'), parts.hpPanel));
  }

  let form = null;      // the add form: a draft output
  function outputForm(f, parts) {
    const field = (label, el) => h('label', { class: 'srow' }, h('b', {}, label), el);
    const name = h('input', { value: f.name, placeholder: 'e.g. Office headphones', 'aria-label': 'Name', oninput: e => { f.name = e.target.value; } });
    const kind = h('select', { 'aria-label': 'Kind', onchange: e => { f.kind = e.target.value; } }, ...Object.entries(KINDS).map(([k, l]) => h('option', { value: k, selected: k === f.kind }, l)));
    const match = h('input', { value: f.match, placeholder: f.via === 'cast' ? 'cast target id' : 'the name the system shows, e.g. WH-1000XM5', 'aria-label': 'Plays through', oninput: e => { f.match = e.target.value; } });
    const link = h('select', { 'aria-label': 'Also a player', onchange: e => { f.playerKey = e.target.value; } }, h('option', { value: '' }, 'No: only an output'), ...parts.model.players.map(p => h('option', { value: p.key, selected: p.key === f.playerKey }, p.name)));
    return h('div', { class: 'lib-card' }, h('b', {}, 'Add headphones or speakers'), field('Name', name), field('Kind', kind), field('Plays through', match), field('Also a player', link),
      h('div', { class: 'dt-row' }, h('span', { class: 'grow' }), h('button', { class: 'link', onclick: () => { form = null; parts.repaint(); } }, 'Cancel'), h('button', { class: 'btn primary', onclick: () => { const o = parts.addOutput(f); form = null; go('outputs', 'out:' + o.id); } }, 'Add')));
  }

  function outputPage(o, parts) {
    const pl = o.playerKey && parts.model.players.find(p => p.key === o.playerKey);
    const name = h('input', { value: o.name, 'aria-label': 'Name', onchange: e => parts.updateOutput(o.id, { name: e.target.value.trim() || o.name }) });
    const kind = h('select', { 'aria-label': 'Kind', onchange: e => parts.updateOutput(o.id, { kind: e.target.value }) }, ...Object.entries(KINDS).map(([k, l]) => h('option', { value: k, selected: k === o.kind }, l)));
    const match = h('input', { value: o.match, 'aria-label': 'Plays through', onchange: e => parts.updateOutput(o.id, { match: e.target.value.trim() }) });
    const link = h('select', { 'aria-label': 'Also a player', onchange: e => parts.updateOutput(o.id, { playerKey: e.target.value }) }, h('option', { value: '' }, 'No: only an output'), ...parts.model.players.map(p => h('option', { value: p.key, selected: p.key === o.playerKey }, p.name)));
    return h('div', { class: 'dt-page' },
      h('div', { class: 'dt-head' }, h('div', { class: 'grow' }, h('h3', {}, o.name), h('div', { class: 'dt-row muted small' }, dot(o.connected ? 'ok' : 'off'), h('span', {}, `${KINDS[o.kind] || o.kind} · ${o.via === 'cast' ? 'cast' : 'through this computer'} · ${o.current ? 'playing now' : o.connected ? 'connected' : 'not connected'}`), pl ? h('span', { class: 'chip' }, 'also a player') : '')),
        confirmRemove === o.id ? h('span', { class: 'dv-confirm' }, 'Remove this output? Its card, if any, stays as a player.', h('button', { class: 'btn', onclick: () => { confirmRemove = ''; parts.removeOutput(o.id); go('outputs', 'home'); } }, 'Remove'), h('button', { class: 'link', onclick: () => { confirmRemove = ''; parts.repaint(); } }, 'Keep'))
          : h('button', { class: 'btn', onclick: () => { confirmRemove = o.id; parts.repaint(); } }, 'Remove')),
      h('div', { class: 'lib-card' }, h('label', { class: 'srow' }, h('b', {}, 'Name'), name), h('label', { class: 'srow' }, h('b', {}, 'Kind'), kind),
        h('label', { class: 'srow' }, h('span', {}, h('b', {}, 'Plays through'), h('small', {}, o.via === 'cast' ? 'The cast target’s id.' : 'The name the system gives this output; bootleg matches it without regard to case.')), match),
        h('label', { class: 'srow' }, h('span', {}, h('b', {}, 'Also a player'), h('small', {}, 'A speaker with a card or its own player: its sync and its sound share this page.')), link)),
      pl ? h('div', { class: 'lib-card' }, h('div', { class: 'dt-row' }, h('b', { class: 'grow' }, `Player: ${pl.name}`), h('button', { class: 'link', onclick: () => go('players', pl.key) }, 'Open its player page')), ...pl.storage.map(m => parts.pairedCard(m))) : '',
      h('div', { class: 'lib-card' }, h('b', {}, 'Sound'), h('div', { class: 'muted small' }, 'EQ and headphone correction for this output come with the EQ profiles tab. Until then the Equalizer page in the left pane sets it, and remembers the headphones you pick for each output name.')));
  }
  let confirmRemove = '';

  function tabs(model, parts) {
    let type = TYPES.find(t => t.id === top); if (!type) { type = TYPES[0]; top = type.id; }
    const isOut = type.id === 'outputs', items = isOut ? parts.outputs.outputs : model.players, keyOf = x => isOut ? 'out:' + x.id : x.key;
    const cur = sub === 'home' ? null : items.find(x => keyOf(x) === sub);
    if (sub !== 'home' && !cur) sub = 'home';      // that device is gone (forgotten, removed, its storage hidden)
    const count = t => t.id === 'outputs' ? parts.outputs.outputs.length : model.players.length;
    const stateOf = x => isOut ? (x.connected ? 'ok' : 'off') : statusOf(x).dot;
    return h('div', { class: 'devices dt' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Devices'), h('span', { class: 'muted small' }, 'Players you sync to, and what you listen on; EQ profiles and capture follow.')),
      h('div', { class: 'dt-tabs', role: 'tablist', 'aria-label': 'Device types', onkeydown: keys },
        ...TYPES.map(t => h('button', { class: 'dt-tab' + (t.id === top ? ' on' : ''), role: 'tab', 'aria-selected': String(t.id === top), tabindex: t.id === top ? 0 : -1, onclick: () => go(t.id, 'home') }, t.label, h('span', { class: 'chip' }, String(count(t)))))),
      h('div', { class: 'dt-subs', role: 'tablist', 'aria-label': type.label, onkeydown: keys },
        h('button', { class: 'dt-sub home' + (sub === 'home' ? ' on' : ''), role: 'tab', 'aria-selected': String(sub === 'home'), tabindex: sub === 'home' ? 0 : -1, onclick: () => go(top, 'home') }, isOut ? '☰ Add & choose' : '☰ Pair & sync'),
        ...items.map(x => h('button', { class: 'dt-sub' + (keyOf(x) === sub ? ' on' : ''), role: 'tab', 'aria-selected': String(keyOf(x) === sub), tabindex: keyOf(x) === sub ? 0 : -1, onclick: () => go(top, keyOf(x)) }, dot(stateOf(x)), x.name))),
      h('div', { class: 'dt-crumb muted small' }, type.label, ' › ', cur ? cur.name : isOut ? 'Add & choose' : 'Pair & sync'),
      isOut ? (cur ? outputPage(cur, parts) : outputsHome(parts)) : (cur ? player(cur, parts) : home(model, parts)));
  }

  // a repaint (the page refreshes itself every 15 s) keeps focus and the caret where they were
  const FOCUS = 'input, select, textarea, [role=tab]';
  return { paint: (model, parts) => {
      parts.model = model; const was = document.activeElement, at = root.contains(was) && was.matches?.(FOCUS) ? [...root.querySelectorAll(FOCUS)].indexOf(was) : -1, caret = at >= 0 ? [was.selectionStart, was.selectionEnd] : null;
      root.replaceChildren(tabs(model, parts));
      if (at >= 0) { const n = root.querySelectorAll(FOCUS)[at]; n?.focus(); try { if (caret?.[0] != null) n.setSelectionRange(...caret); } catch { /* not a text field */ } } },
    go };
}
