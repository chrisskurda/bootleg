// The Devices page, tabbed: a row of device types, then for the type its setup tab and one tab per device. One page per
// device however it is reached (docs/PLAN.md, Devices redesign). Drawing only: the data comes from devices-model.js and the
// sync logic, cards and forms from devices-ui.js, which hands them over in `parts`. Desktop app only, like the page it grows from.
import { TYPES, KINDS, CAPTURE_KINDS, specOf, baseName, groupProfiles, profilesOf, preferredOf, statusOf, spaceParts, likelyPlayer } from '/lib/devices-model.js';
import { SUPPORT_LABEL, matchProfile } from '/lib/device-profiles.js';
import { BANDS, PRESETS, GAIN, PREAMP, clean, differs, curveDb, usedBy } from '/lib/eq.js';
import { loadCatalog, search as searchHp } from '/lib/headphones.js';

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
      alsoOutput(p, parts), playerProfiles(p, parts),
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
      o.hp || pl ? h('div', { class: 'dt-chips' }, o.hp ? h('span', { class: 'chip' }, 'Headphone profile') : '', pl ? h('span', { class: 'chip' }, 'Also a player') : '') : '');
  }

  function outputsHome(parts) {
    const { outputs, detected } = parts.outputs, draft = form;
    return h('div', { class: 'dt-page' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Your headphones & speakers'), h('button', { class: 'btn', onclick: parts.rescan }, 'Look again')),
      h('div', { class: 'muted small' }, 'Name what you listen on. bootleg tells which one is playing from the name the system gives it (Bluetooth, USB, the computer’s speakers) or from a cast target. EQ for each comes with its own profile.'),
      outputs.length ? h('div', { class: 'dt-grid' }, ...outputs.map(o => outputCard(o, parts))) : h('div', { class: 'empty' }, h('b', {}, 'No outputs yet.'), h('br'), 'Add the headphones or speaker you are using now from what is detected below.'),
      mergeOffer(parts), offerProfiles(parts),
      detected.length ? h('div', { class: 'lib-card' }, h('b', {}, 'Detected now'), ...detected.map(d => h('div', { class: 'player-row' }, h('b', {}, d.name), h('span', { class: 'muted small' }, d.via === 'cast' ? ' cast target' : ' the output in use'), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => { form = { name: d.name, kind: d.via === 'cast' ? 'speaker' : 'headphones', via: d.via, match: d.match, playerKey: likelyPlayer(d.name, parts.model.players)?.key || '' }; parts.repaint(); } }, 'Add…')))) : '',
      draft ? outputForm(draft, parts) : h('div', {}, h('button', { class: 'btn', onclick: () => { form = { name: '', kind: 'headphones', via: 'system', match: '', playerKey: '' }; parts.repaint(); } }, 'Add by hand…')),
      h('div', { class: 'lib-card' }, h('b', {}, 'Headphone profiles'), h('div', { class: 'muted small' }, 'The AutoEq list and the ones you chose. Sent to players with a sync.'), parts.hpPanel));
  }

  // headphone profiles you chose that are not devices yet: one button makes each (or all) a device
  function offerProfiles(parts) {
    const left = parts.profilesLeft || []; if (!left.length) return '';
    const groups = groupProfiles(left), make = ms => { const o = parts.addProfilesOutput(ms.map(m => m.id)); return o; };
    return h('div', { class: 'lib-card' }, h('div', { class: 'dt-row' }, h('span', { class: 'grow' }, h('b', {}, 'Your headphone profiles'), h('div', { class: 'muted small' }, 'Make a profile a device: it keeps its specs, what is synced and its sound on one page, connected or not. Profiles of the same headphones become one device, with the one to use chosen on its page.')),
      groups.length > 1 ? h('button', { class: 'btn', onclick: () => { for (const [, ms] of groups) make(ms); } }, `Make all ${groups.length} devices`) : ''),
      ...groups.map(([base, ms]) => h('div', { class: 'dt-row' }, h('span', { class: 'grow' }, h('b', {}, ms.length > 1 ? base : ms[0].name), h('span', { class: 'muted small' }, ms.length > 1 ? ` ${ms.length} profiles: ${ms.map(m => specOf(m).label).join(', ')}` : ` ${specLine(specOf(ms[0], parts.mineVariant(ms[0].id) | 0))}`)),
        h('button', { class: 'btn', onclick: () => { const o = make(ms); if (o) go('outputs', 'out:' + o.id); } }, ms.length > 1 ? `Make a device (${ms.length} profiles)` : 'Make a device'))));
  }
  // devices that are the same headphones (the same name before any brackets) can be merged into one
  function mergeOffer(parts) {
    const by = new Map(); for (const o of parts.outputs.outputs.filter(o => o.hp)) by.set(baseName(o.name), [...(by.get(baseName(o.name)) || []), o]);
    const dup = [...by].filter(([, os]) => os.length > 1); if (!dup.length) return '';
    return h('div', { class: 'lib-card' }, h('b', {}, 'The same headphones, more than once'), ...dup.map(([base, os]) => h('div', { class: 'dt-row' }, h('span', { class: 'grow' }, `${os.length} devices for ${base}`),
      h('button', { class: 'btn', onclick: () => { const m = parts.mergeOutputs(os.map(o => o.id)); if (m) go('outputs', 'out:' + m.id); } }, 'Merge into one'))));
  }
  const specLine = sp => [{ 'over-ear': 'Over-ear', 'in-ear': 'In-ear', earbud: 'Earbud' }[sp.form] || sp.form, sp.src && `${sp.src}${sp.rig ? ` (${sp.rig})` : ''}`, `${sp.filters} filters`, `preamp ${sp.pre} dB`].filter(Boolean).join(' · ');

  // the left pane, once for the whole page: a switch for each page a plugin or extension adds there (CD, Record, Equalizer)
  function leftBar(parts) {
    const nav = parts.nav, mine = nav ? nav.list().filter(v => ['cd', 'capture', 'equalizer'].includes(v.extId)) : []; if (!mine.length) return '';
    return h('div', { class: 'dt-left dt-row muted small' }, h('span', {}, 'In the left pane:'), ...mine.map(v => h('label', { class: 'dt-row' }, h('input', { type: 'checkbox', checked: !nav.hidden(v.id), 'aria-label': `Show ${v.title} in the left pane`, onchange: e => { nav.setHidden(v.id, !e.target.checked); parts.repaint(); } }), v.title,
      h('button', { class: 'link small', onclick: e => { e.preventDefault(); nav.open(v.id); } }, 'Open'))));
  }
  // the plugins' own choices that are not one device's: which drive rips and which input records
  function defaults(parts) {
    const cap = parts.capture; if (!cap) return '';
    const pick = (kind, plugin, key, label) => { const xs = parts.sources.filter(x => x.kind === kind); if (!xs.length) return '';
      return h('label', { class: 'srow' }, h('span', {}, h('b', {}, label), h('small', {}, `The ${PAGE[kind]} page starts with this one.`)), h('select', { 'aria-label': label, onchange: e => { cap.set(plugin, key, e.target.value); parts.repaint(); } }, ...xs.map(x => h('option', { value: x.id, selected: x.id === cap.setting(plugin, key, '') }, x.name)))); };
    const rows = [pick('cd', 'cd', 'drive', 'Rip with'), pick('record', 'capture', 'device', 'Record with')].filter(Boolean);
    return rows.length ? h('div', { class: 'lib-card' }, h('b', {}, 'Defaults'), ...rows) : '';
  }

  // what an output can do, said plainly: where it plays, what shapes its sound, what it carries
  function capabilities(o, parts) {
    const c = parts.eqc, pl = o.playerKey && parts.model.players.find(p => p.key === o.playerKey), prof = o.eq && o.eq !== 'off' && c ? c.eq.get(o.eq) : null;
    const rows = [['Plays', o.via === 'cast' ? 'Over the network: the target plays the music itself' : 'Through this computer’s output'],
      ['EQ', o.via === 'cast' ? 'Not applied (the target plays it)' : o.eq === 'off' ? 'Off for this output' : prof ? `Preset “${prof.name}”${o.eqAuto ? ' (its headphone correction)' : ''}` : 'The systemwide EQ'],
      ['Headphone profile', o.hp ? 'From the AutoEq list (below); its correction is an EQ preset' : 'None: tick a model in Headphone profiles to add one'],
      ['Player', pl ? `Yes: ${pl.name}` : 'No: only an output']];
    return h('div', { class: 'lib-card' }, h('b', {}, 'What it can do'), ...rows.map(([k, v]) => h('div', { class: 'dt-row' }, h('span', { class: 'muted small dt-k' }, k), h('span', { class: 'grow' }, v))));
  }
  // a headphone device's profiles: the specs of each (kept with the device, so they show with nothing connected), the one to use, the
  // measurement, which players get which, and merging with another device of the same headphones
  function profileCard(o, parts) {
    const ps = profilesOf(o), pref = preferredOf(o), sync = parts.synced?.(o) || [], many = ps.length > 1;
    const row = p => { const m = parts.hpModel?.(p.id), sp = m ? specOf(m, p.variant | 0) : p;
      return h('div', { class: 'dt-prof' }, h('div', { class: 'dt-row' },
        many ? h('input', { type: 'radio', name: 'pref-' + o.id, checked: p.id === pref?.id, 'aria-label': `Use ${p.label || p.name}`, onchange: () => parts.updateOutput(o.id, { prefer: p.id, hp: p }) }) : '',
        h('span', { class: 'grow' }, many ? h('b', {}, p.label || 'Standard') : '', many ? ' ' : '', h('span', { class: many ? 'muted small' : '' }, specLine(sp))),
        o.connected ? '' : h('span', { class: 'chip' }, 'Saved specs'),
        many ? h('button', { class: 'link small', onclick: () => parts.dropProfileOf(o.id, p.id) }, 'Remove') : ''),
        m && m.variants.length > 1 ? h('label', { class: 'srow' }, h('span', {}, h('b', {}, 'Measurement'), h('small', {}, 'Which measurement the correction comes from.')),
          h('select', { 'aria-label': many ? `Measurement for ${p.label}` : 'Measurement', onchange: e => { const i = +e.target.value, np = specOf(m, i); parts.chooseHp(p.id, i); parts.updateOutput(o.id, { hps: ps.map(x => x.id === p.id ? np : x), ...(p.id === pref?.id ? { hp: np } : {}) }); } },
            ...m.variants.map((v, i) => h('option', { value: i, selected: i === (p.variant | 0) }, `${v.src}${v.rig ? ` (${v.rig})` : ''}`)))) : ''); };
    const others = parts.outputs.outputs.filter(x => x.hp && x.id !== o.id);
    return h('div', { class: 'lib-card' }, h('b', {}, many ? `Headphone profiles · ${ps.length}` : 'Headphone profile'), h('div', { class: 'muted small' }, (many ? 'The chosen one is what players are sent and what this computer’s EQ uses. A player can use another (below, or on its own page). ' : '') + 'On this computer its correction is an ordinary EQ preset: see “EQ for this output”, below.'), ...ps.map(row),
      sync.length ? h('div', {}, h('div', { class: 'muted small' }, 'Synced to'), ...sync.map(s => h('div', { class: 'dt-row' }, h('span', { class: 'grow' }, `${s.player} (${s.mode === 'all' ? 'the whole list' : 'my headphones'})`), many ? profileFor(o, s.key, parts) : '')))
        : h('div', { class: 'dt-row muted small' }, 'Not synced to a player yet: pick “My headphones” on a player’s page.'),
      others.length ? h('label', { class: 'srow' }, h('span', {}, h('b', {}, 'Merge with'), h('small', {}, 'Another device that is these same headphones: its profiles join this one.')),
        h('select', { 'aria-label': 'Merge with', onchange: e => { if (e.target.value) { parts.mergeOutputs([o.id, e.target.value]); } } }, h('option', { value: '' }, 'Choose…'), ...others.map(x => h('option', { value: x.id }, x.name)))) : '');
  }
  // which profile one player is sent for a device with several: its own choice, else the device's
  const profileFor = (o, playerKey, parts) => h('select', { 'aria-label': 'Profile for this player', onchange: e => { const ov = { ...(o.overrides || {}) }; if (e.target.value) ov[playerKey] = e.target.value; else delete ov[playerKey]; parts.updateOutput(o.id, { overrides: ov }); } },
    h('option', { value: '' }, `Same as the device (${preferredOf(o)?.label || 'first'})`), ...profilesOf(o).map(p => h('option', { value: p.id, selected: o.overrides?.[playerKey] === p.id }, p.label || p.name)));
  // on a player's page: the headphones with several profiles that it carries, and which each one is sent
  function playerProfiles(p, parts) {
    const mine = parts.outputs.outputs.filter(o => profilesOf(o).length > 1 && (parts.synced?.(o) || []).some(s => s.key === p.key)); if (!mine.length) return '';
    return h('div', { class: 'lib-card' }, h('b', {}, 'Headphone profiles it gets'), h('div', { class: 'muted small' }, 'Headphones with several profiles: pick which one this player is sent (the others stay on the computer).'),
      ...mine.map(o => h('div', { class: 'dt-row' }, h('span', { class: 'grow' }, o.name), profileFor(o, p.key, parts))));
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
      o.hp ? profileCard(o, parts) : '', capabilities(o, parts),
      sound(o, parts));
  }
  let confirmRemove = '';
  // the output's sound: the systemwide EQ unless it has one of its own (an ordinary EQ preset; a headphone device's is its correction)
  function sound(o, parts) {
    const c = parts.eqc; if (!c) return h('div', { class: 'lib-card' }, h('b', {}, 'Sound'), h('div', { class: 'muted small' }, 'EQ is not available here.'));
    const all = c.eq.all(), def = c.eq.get(c.eq.defaultId()), auto = o.hp && o.eqAuto, own = o.eq && o.eq !== 'off' ? c.eq.get(o.eq) : null, pref = o.hp ? preferredOf(o) : null;
    const value = auto ? '__hp' : o.eq === 'off' ? 'off' : o.eq || '';
    return h('div', { class: 'lib-card' }, h('b', {}, 'Sound'),
      o.via === 'cast' ? h('div', { class: 'muted small' }, 'A cast target plays the music itself, so bootleg’s EQ does not reach it.') : h('div', {},
        h('label', { class: 'srow' }, h('span', {}, h('b', {}, 'EQ for this output'), h('small', {}, 'Used while this is the output playing. Otherwise the systemwide EQ applies (EQ tab).')),
          h('select', { 'aria-label': 'EQ for this output', onchange: async e => { const v = e.target.value; parts.updateOutput(o.id, v === '__hp' ? { eqAuto: true, eq: '' } : { eq: v, eqAuto: false }); await c.refresh(); } },
            h('option', { value: '', selected: value === '' }, `Systemwide EQ (${def ? def.name : 'flat'})`), ...(o.hp ? [h('option', { value: '__hp', selected: value === '__hp' }, `Headphone correction (${pref?.label && pref.label !== 'Standard' ? pref.label : pref?.name || ''})`)] : []), h('option', { value: 'off', selected: value === 'off' }, 'No EQ'), ...all.map(p => h('option', { value: p.id, selected: p.id === o.eq && !auto }, p.name)))),
        own ? h('div', { class: 'dt-row' }, h('span', { class: 'chip' }, own.name), h('button', { class: 'link', onclick: () => go('eq', 'eq:' + own.id) }, 'Edit this preset')) : ''));
  }

  // ---- EQ profiles: the library, and the editor for one ----
  let editing = null, hpOpen = false, hpQuery = '', confirmDelete = '', dragging = false;      // editing: { id, draft, saved }
  const label = hz => hz >= 1000 ? hz / 1000 + 'k' : String(hz), db = v => (v > 0 ? '+' : '') + v + ' dB';
  const themed = (name, fallback) => getComputedStyle(root).getPropertyValue(name).trim() || fallback;
  function drawCurve(canvas, profile) {
    const w = canvas.width = (canvas.clientWidth || 600) * devicePixelRatio, ht = canvas.height = 120 * devicePixelRatio, g = canvas.getContext('2d'), pts = curveDb(profile, 48000, 160);
    g.clearRect(0, 0, w, ht); g.strokeStyle = themed('--line', '#444'); g.beginPath(); g.moveTo(0, ht / 2); g.lineTo(w, ht / 2); g.stroke();
    g.strokeStyle = themed('--accent2', '#f5a'); g.lineWidth = 2 * devicePixelRatio; g.beginPath();
    pts.forEach((v, i) => { const y = ht / 2 - Math.max(-18, Math.min(18, v)) / 15 * (ht / 2); i ? g.lineTo(i / (pts.length - 1) * w, y) : g.moveTo(0, y); }); g.stroke();
  }
  function eqHome(parts) {
    const c = parts.eqc, all = c.eq.all(), outs = parts.outputs.outputs, now = c.now, nowProfile = now.profile && c.eq.get(now.profile);
    return h('div', { class: 'dt-page' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'EQ'), h('button', { class: 'btn primary', onclick: () => { const p = c.eq.create({ name: 'New preset' }); go('eq', 'eq:' + p.id); } }, 'New preset')),
      h('div', { class: 'lib-card' },
        h('label', { class: 'srow' }, h('span', {}, h('b', {}, 'Systemwide EQ'), h('small', {}, 'Always on: shapes everything you hear, on any output. An output with an EQ of its own (a headphone’s correction, say; set on its page) uses that instead while it is the one playing.')),
          h('select', { 'aria-label': 'Systemwide EQ', onchange: async e => { c.eq.setDefault(e.target.value); await c.refresh(); parts.repaint(); } }, h('option', { value: '' }, 'Flat (no EQ)'), ...all.map(p => h('option', { value: p.id, selected: p.id === c.eq.defaultId() }, p.name)))),
        c.extensionOn ? h('div', { class: 'err small' }, 'The Equalizer extension is on and is doing the EQ, so nothing here applies yet. Turn it off in Settings → Extensions; its curve and remembered headphones are already here as presets.') : '',
        h('div', { class: 'muted small' }, !now.applying ? (c.extensionOn ? '' : 'Not applying: EQ was turned off.') : now.output ? `Now playing through ${now.output}: ${nowProfile ? (usedBy(nowProfile.id, outs).length ? 'its own EQ, ' : 'the systemwide EQ, ') + nowProfile.name : 'flat'}` : 'Now: the output in use is not known (the desktop app reads it).')),
      h('div', { class: 'dt-grid' }, ...all.map(p => h('button', { class: 'dt-card', onclick: () => go('eq', 'eq:' + p.id) },
        h('div', { class: 'dt-row' }, h('b', { class: 'grow' }, p.name), p.builtin ? h('span', { class: 'chip' }, 'built in') : ''),
        h('div', { class: 'muted small' }, p.hp ? `${p.hp.name} correction${p.gains.some(g => g) ? ' + bands' : ''}` : p.gains.some(g => g) ? 'Ten bands' : 'Flat'),
        h('div', { class: 'muted small' }, appliedText(p, outs, c))))));
  }
  const appliedText = (p, outs, c) => { const u = usedBy(p.id, outs).map(o => o.name); if (c.eq.defaultId() === p.id) u.push('systemwide'); return u.length ? 'Used by ' + u.join(', ') : 'Not used yet'; };

  function eqEditor(p, parts) {
    const c = parts.eqc;
    if (!editing || editing.id !== p.id) { editing = { id: p.id, draft: clean(p), saved: p }; editing.draft.id = p.id; hpOpen = false; hpQuery = ''; }
    const e = editing, d = e.draft, lock = !!p.builtin;
    const curve = h('canvas', { class: 'dt-curve', 'aria-label': 'Response' });
    const status = h('span', {}), save = h('button', { class: 'btn primary' }, 'Save preset'), revert = h('button', { class: 'btn' }, 'Revert');
    const note = () => { const dirty = differs(d, e.saved); status.className = 'chip'; status.textContent = lock ? 'Built in' : dirty ? 'Unsaved changes' : 'Saved'; save.disabled = lock || !dirty; revert.disabled = lock || !dirty; };
    const touch = () => { drawCurve(curve, d); note(); c.preview(d); };
    const vals = [], sliders = BANDS.map((f, i) => { const v = h('span', { class: 'mono small' }, db(d.gains[i])); vals.push(v);
      return h('div', { class: 'dt-band' }, h('input', { class: 'dt-vslider', type: 'range', min: GAIN.min, max: GAIN.max, step: 0.5, value: d.gains[i], disabled: lock, 'aria-label': label(f) + ' Hz', oninput: ev => { d.gains[i] = +ev.target.value; v.textContent = db(d.gains[i]); touch(); } }), v, h('b', { class: 'small' }, label(f))); });
    const preV = h('span', { class: 'mono small' }, db(d.preamp));
    const pre = h('div', { class: 'dt-band dt-pre' }, h('input', { class: 'dt-vslider', type: 'range', min: PREAMP.min, max: PREAMP.max, step: 0.5, value: d.preamp, disabled: lock, 'aria-label': 'Preamp', oninput: ev => { d.preamp = +ev.target.value; preV.textContent = db(d.preamp); touch(); } }), preV, h('b', { class: 'small muted' }, 'PRE'));
    const loadGains = g => { g.forEach((v, i) => { d.gains[i] = v; sliders[i].querySelector('input').value = v; vals[i].textContent = db(v); }); touch(); };
    revert.onclick = () => { editing = null; c.preview(null); parts.repaint(); };
    save.onclick = () => { c.eq.save({ ...d, id: p.id }); editing = null; c.preview(null); parts.repaint(); };
    const nameIn = h('input', { value: d.name, 'aria-label': 'Preset name', disabled: lock, class: 'dt-name', oninput: ev => { d.name = ev.target.value; note(); } });
    const used = usedBy(p.id, parts.outputs.outputs).map(o => o.name); if (c.eq.defaultId() === p.id) used.push('systemwide (every output without its own)');
    const hpBox = h('div', { class: 'dt-hp' });
    const paintHp = async () => {
      const cat = hpOpen ? await loadCatalog().catch(() => null) : null;
      const mine = new Set(parts.mineHp()), found = !cat ? [] : hpQuery.trim() ? searchHp(cat.models, hpQuery) : cat.models.filter(m => mine.has(m.id));
      hpBox.replaceChildren(h('div', { class: 'dt-row' }, h('span', { class: 'muted' }, 'Headphone correction'), h('b', { class: 'grow' }, d.hp ? d.hp.name : 'None'), d.hp ? h('span', { class: 'muted small' }, `${d.hp.src} · ${d.hp.f.length} filters · preamp ${d.hp.pre} dB`) : '',
        lock ? '' : h('button', { class: 'btn', onclick: () => { hpOpen = !hpOpen; paintHp(); } }, hpOpen ? 'Close' : 'Choose…'), d.hp && !lock ? h('button', { class: 'btn', onclick: () => { d.hp = null; paintHp(); touch(); } }, 'None') : ''),
        hpOpen ? h('div', {}, h('input', { type: 'search', placeholder: 'Search headphones…', value: hpQuery, 'aria-label': 'Search headphones', oninput: ev => { hpQuery = ev.target.value; paintHp().then(() => hpBox.querySelector('input[type=search]')?.focus()); } }),
          h('div', { class: 'small' }, ...found.slice(0, 12).map(m => h('div', {}, h('button', { class: 'link', onclick: () => { const v = m.variants[(parts.mineVariant(m.id)) | 0] || m.variants[0]; d.hp = { id: m.id, name: m.name, src: v.src, pre: v.pre, f: v.f }; hpOpen = false; paintHp(); touch(); } }, m.name)))),
          cat && !found.length ? h('div', { class: 'muted small' }, hpQuery.trim() ? 'Nothing matches.' : 'Search the whole list, or choose some under Headphones & speakers → Headphone profiles.') : '') : '');
    };
    paintHp(); requestAnimationFrame(() => { drawCurve(curve, d); note(); });
    return h('div', { class: 'dt-page' },
      h('div', { class: 'dt-head' }, nameIn, status, h('span', { class: 'grow' }), revert,
        h('button', { class: 'btn', onclick: () => { const n = c.eq.create({ ...d, name: lock || !differs(d, e.saved) ? d.name + ' copy' : d.name, hp: d.hp }); if (!lock) { editing = null; c.preview(null); } go('eq', 'eq:' + n.id); } }, 'Save as new'), save),
      h('div', { class: 'dt-row' }, h('span', { class: 'muted small' }, 'Start from'), ...Object.entries(PRESETS).map(([n, g]) => h('button', { class: 'seg-btn mini', disabled: lock, onclick: () => loadGains(g) }, n))),
      h('div', { class: 'lib-card' }, hpBox, curve, h('div', { class: 'dt-bands' }, pre, ...sliders), h('div', { class: 'muted small' }, 'Shapes what you hear; the visualizer and meters still see the music as it is.')),
      h('div', { class: 'dt-row muted small' }, h('span', {}, 'Applied to'), ...(used.length ? used.map(u => h('span', { class: 'chip' }, u)) : [h('span', {}, 'nothing yet: pick it on a headphone or speaker')])),
      lock ? '' : confirmDelete === p.id ? h('span', { class: 'dv-confirm' }, 'Delete this preset? Outputs using it go back to the systemwide EQ.', h('button', { class: 'btn', onclick: () => { confirmDelete = ''; parts.dropProfile(p.id); editing = null; c.preview(null); go('eq', 'home'); } }, 'Delete'), h('button', { class: 'link', onclick: () => { confirmDelete = ''; parts.repaint(); } }, 'Keep'))
        : h('div', {}, h('button', { class: 'link', onclick: () => { confirmDelete = p.id; parts.repaint(); } }, 'Delete this preset')));
  }


  // ---- Capture: the CD drives and recording inputs, and what came from them ----
  // The CD and Record plugins do the work (their pages); this tab is where their devices live: which input is the default, what a
  // device has made (read from the notes' provenance, the same record the Notes and Shows pages show), and the way into Shows and Notes.
  const KIND_WORD = { cd: 'CD drive', record: 'Recording input' }, PAGE = { cd: 'CD', record: 'Record' };
  const titleOf = (r, parts) => { const t = parts.lib?.tracks?.find(x => parts.keyOf(x) === r.key); return t ? `${t.artist ? t.artist + ' – ' : ''}${t.title}` : r.key; };
  const madeList = (rs, parts) => rs.length ? h('div', {}, ...rs.slice(0, 8).map(r => h('div', { class: 'dt-row' }, h('span', { class: 'grow' }, titleOf(r, parts)), h('span', { class: 'muted small' }, `${CAPTURE_KINDS[r.provenance.kind]}${r.provenance.date ? ' · ' + String(r.provenance.date).slice(0, 10) : ''}`))), rs.length > 8 ? h('div', { class: 'muted small' }, `and ${rs.length - 8} more in Notes`) : '') : h('div', { class: 'muted small' }, 'Nothing yet.');
  const enginesRow = parts => h('div', { class: 'dt-row' }, h('span', { class: 'grow muted small' }, 'What is captured goes to the library with its provenance; tag it, add show notes and sources there.'),
    ...(parts.nav ? [['tracks', 'Library'], ['shows', 'Shows'], ['notes', 'Notes']].map(([v, t]) => h('button', { class: 'link', onclick: () => parts.nav.open(v) }, t)) : []));
  function captureHome(parts) {
    const src = parts.sources, made = parts.made;
    return h('div', { class: 'dt-page' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Capture'), h('button', { class: 'btn', onclick: parts.repaint }, 'Look again')),
      h('div', { class: 'muted small' }, 'The drives and inputs you bring music in with. A CD drive rips, an input records a record, a tape or a show.'),
      src.length ? h('div', { class: 'dt-grid' }, ...src.map(x => h('button', { class: 'dt-card', onclick: () => go('capture', 'cap:' + x.plugin + ':' + x.id) },
        h('div', { class: 'dt-row' }, dot('ok'), h('b', { class: 'grow' }, x.name), h('span', { class: 'muted small' }, KIND_WORD[x.kind])),
        h('div', { class: 'muted small' }, x.detail || ' '), h('div', { class: 'dt-chips' }, h('span', { class: 'chip' }, `${parts.madeBy(x.name).length} made`)))))
        : h('div', { class: 'empty' }, h('b', {}, 'No capture devices.'), h('br'), 'Turn on the CD or Record plugin in Settings → Extensions, with a drive or an input connected.'),
      h('div', { class: 'lib-card' }, h('b', {}, `Captured so far · ${made.total}`), made.total ? h('div', { class: 'dt-chips' }, ...Object.entries(made.counts).map(([k, n]) => h('span', { class: 'chip' }, `${n} ${CAPTURE_KINDS[k]}`))) : '',
        madeList(made.recent, parts), enginesRow(parts)),
      defaults(parts));
  }
  function capturePage(x, parts) {
    const view = parts.nav?.list().find(v => v.extId === x.plugin), mine = parts.madeBy(x.name);
    return h('div', { class: 'dt-page' },
      h('div', { class: 'dt-head' }, h('div', { class: 'grow' }, h('h3', {}, x.name), h('div', { class: 'dt-row muted small' }, dot('ok'), h('span', {}, `${KIND_WORD[x.kind]}${x.detail ? ' · ' + x.detail : ''}`))),
        view ? h('button', { class: 'btn primary', onclick: () => parts.nav.open(view.id) }, `Open ${PAGE[x.kind]}`) : ''),
      h('div', { class: 'lib-card' }, h('b', {}, `Made with it · ${mine.length}`), h('div', { class: 'muted small' }, 'Found by the device’s name in each recording’s provenance (set when a rip, a recording or a show is imported).'), madeList(mine, parts), enginesRow(parts)));
  }

  function tabs(model, parts) {
    const types = TYPES.filter(t => (t.id !== 'eq' || parts.eqc) && (t.id !== 'capture' || parts.capture));
    if (editing && !(top === 'eq' && sub === 'eq:' + editing.id)) { editing = null; parts.eqc?.preview(null); }
    let type = types.find(t => t.id === top); if (!type) { type = types[0]; top = type.id; }
    const isOut = type.id === 'outputs', isEq = type.id === 'eq', isCap = type.id === 'capture', c = parts.eqc;
    const items = isOut ? parts.outputs.outputs : isEq ? c.eq.all().filter(p => !p.builtin) : isCap ? parts.sources : model.players, keyOf = x => isOut ? 'out:' + x.id : isEq ? 'eq:' + x.id : isCap ? 'cap:' + x.plugin + ':' + x.id : x.key;
    const cur = sub === 'home' ? null : (isEq ? c.eq.all() : items).find(x => keyOf(x) === sub);
    if (sub !== 'home' && !cur) sub = 'home';      // that device is gone (forgotten, removed, its storage hidden)
    const count = t => t.id === 'outputs' ? parts.outputs.outputs.length : t.id === 'eq' ? parts.eqc.eq.all().length : t.id === 'capture' ? parts.sources.length : model.players.length;
    const stateOf = x => isCap ? 'ok' : isOut ? (x.connected ? 'ok' : 'off') : isEq ? (c.now.profile === x.id ? 'ok' : 'off') : statusOf(x).dot;
    return h('div', { class: 'devices dt' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Devices'), h('span', { class: 'muted small' }, 'Players you sync to, and what you listen on; EQ and capture follow.')),
      leftBar(parts),
      h('div', { class: 'dt-tabs', role: 'tablist', 'aria-label': 'Device types', onkeydown: keys },
        ...types.map(t => h('button', { class: 'dt-tab' + (t.id === top ? ' on' : ''), role: 'tab', 'aria-selected': String(t.id === top), tabindex: t.id === top ? 0 : -1, onclick: () => go(t.id, 'home') }, t.label, h('span', { class: 'chip' }, String(count(t)))))),
      h('div', { class: 'dt-subs', role: 'tablist', 'aria-label': type.label, onkeydown: keys },
        h('button', { class: 'dt-sub home' + (sub === 'home' ? ' on' : ''), role: 'tab', 'aria-selected': String(sub === 'home'), tabindex: sub === 'home' ? 0 : -1, onclick: () => go(top, 'home') }, isOut ? '☰ Add & choose' : isEq ? '☰ Presets' : isCap ? '☰ Sources' : '☰ Pair & sync'),
        ...items.map(x => h('button', { class: 'dt-sub' + (keyOf(x) === sub ? ' on' : ''), role: 'tab', 'aria-selected': String(keyOf(x) === sub), tabindex: keyOf(x) === sub ? 0 : -1, onclick: () => go(top, keyOf(x)) }, dot(stateOf(x)), x.name))),
      h('div', { class: 'dt-crumb muted small' }, type.label, ' › ', cur ? cur.name : isOut ? 'Add & choose' : isEq ? 'Presets' : isCap ? 'Sources' : 'Pair & sync'),
      isCap ? (cur ? capturePage(cur, parts) : captureHome(parts)) : isEq ? (cur ? eqEditor(cur, parts) : eqHome(parts)) : isOut ? (cur ? outputPage(cur, parts) : outputsHome(parts)) : (cur ? player(cur, parts) : home(model, parts)));
  }

  // a repaint (the page refreshes itself every 15 s) keeps focus and the caret where they were
  const FOCUS = 'input, select, textarea, [role=tab]';
  root.addEventListener('pointerdown', e => { if (e.target?.type === 'range') dragging = true; });
  addEventListener('pointerup', () => { dragging = false; });
  return { paint: (model, parts) => {
      if (dragging) return;      // a slider being dragged is not replaced under the pointer
      parts.model = model; const was = document.activeElement, at = root.contains(was) && was.matches?.(FOCUS) ? [...root.querySelectorAll(FOCUS)].indexOf(was) : -1, caret = at >= 0 ? [was.selectionStart, was.selectionEnd] : null;
      root.replaceChildren(tabs(model, parts));
      if (at >= 0) { const n = root.querySelectorAll(FOCUS)[at]; n?.focus(); try { if (caret?.[0] != null) n.setSelectionRange(...caret); } catch { /* not a text field */ } } },
    go };
}
