// The Devices page, tabbed: a row of device types, then for the type its setup tab and one tab per device. One page per
// device however it is reached (docs/PLAN.md, Devices redesign). Drawing only: the data comes from devices-model.js and the
// sync logic, cards and forms from devices-ui.js, which hands them over in `parts`. Desktop app only, like the page it grows from.
import { TYPES, statusOf, spaceParts } from '/lib/devices-model.js';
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
      ...p.storage.map(m => parts.pairedCard(m)),
      p.linked && !p.storage.length ? h('div', { class: 'muted small' }, 'No synced storage yet. Its storage appears here, with Sync, when it is connected.') : '');
  }

  function tabs(model, parts) {
    const type = TYPES.find(t => t.id === top) || TYPES[0];
    if (type.id !== top) top = type.id;
    const cur = sub === 'home' ? null : model.players.find(p => p.key === sub);
    if (sub !== 'home' && !cur) sub = 'home';      // that device is gone (forgotten, or its storage hidden)
    return h('div', { class: 'devices dt' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Devices'), h('span', { class: 'muted small' }, 'Players you sync to; headphones, speakers and EQ, and capture follow.')),
      h('div', { class: 'dt-tabs', role: 'tablist', 'aria-label': 'Device types', onkeydown: keys },
        ...TYPES.map(t => h('button', { class: 'dt-tab' + (t.id === top ? ' on' : ''), role: 'tab', 'aria-selected': t.id === top, tabindex: t.id === top ? 0 : -1, onclick: () => go(t.id, 'home') }, t.label, h('span', { class: 'chip' }, String(model.players.length))))),
      h('div', { class: 'dt-subs', role: 'tablist', 'aria-label': type.label, onkeydown: keys },
        h('button', { class: 'dt-sub home' + (sub === 'home' ? ' on' : ''), role: 'tab', 'aria-selected': sub === 'home', tabindex: sub === 'home' ? 0 : -1, onclick: () => go(top, 'home') }, '☰ Pair & sync'),
        ...model.players.map(p => h('button', { class: 'dt-sub' + (p.key === sub ? ' on' : ''), role: 'tab', 'aria-selected': p.key === sub, tabindex: p.key === sub ? 0 : -1, onclick: () => go(top, p.key) }, dot(statusOf(p).dot), p.name))),
      h('div', { class: 'dt-crumb muted small' }, type.label, ' › ', cur ? cur.name : 'Pair & sync'),
      cur ? player(cur, parts) : home(model, parts));
  }

  return { paint: (model, parts) => { const el = tabs(model, parts); const focus = document.activeElement?.closest?.('[role=tab]') && root.contains(document.activeElement) ? [...root.querySelectorAll('[role=tab]')].indexOf(document.activeElement) : -1;
      root.replaceChildren(el); if (focus >= 0) root.querySelectorAll('[role=tab]')[focus]?.focus(); }  };
}
