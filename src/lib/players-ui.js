// Devices → paired devices and devices on this network (src/lib/link.js). One pairing per device (owner, 2026-11-28):
// pairing brings remote control with it (remote-link.js), and later Wi-Fi sync and updates. Pairing shows a code on both
// screens and needs a press or tap on the device; nothing pairs without it. A paired device's synced storage (internal
// or a card) is shown with it, matched by the device id it records on that storage (.bootleg/players/<id>.toml).
// Desktop app only.
import { linkAvailable, browsePlayers, pairedPlayers, forgetPlayer, pairPlayer } from './link.js';
import { matchProfile, loadProfiles, SUPPORT_LABEL } from './device-profiles.js';
import { belongsTo } from './owners.js';

export function initPlayers({ h, toast, remotes = null, media = () => [] }) {
  const el = h('div', { class: 'lib-card players' });
  let found = [], paired = [], looking = false, pairing = null, rows = [], profiles = [], openId = null;      // rows: link_devices (online, what each device said about itself)      // pairing: { id, code, name } while waiting for the press
  remotes?.onChange(() => paint());
  async function look() {
    if (looking) return; looking = true; paint();
    try { [found, paired, rows, profiles] = await Promise.all([browsePlayers(4), pairedPlayers(), window.__TAURI__.core.invoke('link_devices'), loadProfiles()]); }
    catch (e) { toast('Devices: ' + (e.message || e), true); }
    looking = false; paint();
  }
  async function pair(p) {
    // a device on a USB cable has a `usb:` address and no port
    const addr = p.addrs[0]?.startsWith('usb:') ? p.addrs[0] : `${p.addrs[0]}:${p.port}`; pairing = { id: p.id, code: '', name: p.name }; paint();
    let coded = false;
    try { const name = await pairPlayer(addr, c => { coded = true; pairing = { id: p.id, ...c }; paint(); }); toast(coded ? `Paired with ${name}: remote control is on whenever it's on the network${addr.startsWith('usb:') ? ' or a cable' : ''}` : `Connected to ${name}${addr.startsWith('usb:') ? ' by USB cable' : ''}`); remotes?.refresh(); }
    catch (e) { toast(String(e.message || e), true); }
    pairing = null; await look();
  }
  async function forget(id, name) {
    try { await forgetPlayer(id); remotes?.refresh(); toast(`Forgot ${name}. Also forget this computer on the device (Settings → Paired computers).`); } catch (e) { toast(String(e.message || e), true); }
    await look();
  }
  // a device's storage: what it owns (or, without an owner recorded, what it used); carried storage shows with its owner
  const storageOf = id => media().filter(m => m.paired && belongsTo(m, id)).map(m => m.name || m.label);
  let change = () => {};
  function paint() {
    change();
    if (!linkAvailable()) { el.replaceChildren(h('div', { class: 'muted small' }, 'Pairing devices needs the bootleg desktop app.')); return; }
    const fresh = found.filter(f => !paired.some(p => p.id === f.id));
    el.replaceChildren(
      h('div', { class: 'lib-head' }, h('b', { class: 'grow' }, 'Paired devices'), h('button', { class: 'btn', disabled: looking, onclick: look }, looking ? 'Looking…' : 'Look again')),
      h('div', { class: 'muted small' }, 'A paired device can control bootleg (remote control) and sync over Wi-Fi whenever both are on the network; its storage appears under Devices below. Pairing is encrypted and needs a press or tap on the device.'),
      ...paired.map(p => {
        const on = found.find(f => f.id === p.id), live = remotes?.connected(p.id), store = storageOf(p.id);
        return [h('div', { class: 'player-row' }, h('button', { class: 'link', title: 'Details', onclick: () => { openId = openId === p.id ? null : p.id; paint(); } }, (openId === p.id ? '▾ ' : '▸ ') + p.name),
          h('span', { class: 'muted small' }, on ? (on.addrs[0]?.startsWith('usb:') ? ' on a USB cable' : ` on the network (${on.addrs[0] || '?'})`) : ' not on the network or a cable now'),
          live ? h('span', { class: 'chip' }, 'remote connected') : '',
          store.length ? h('span', { class: 'muted small' }, ` · synced storage: ${store.join(', ')}`) : '',
          h('span', { class: 'grow' }), h('button', { class: 'link small', onclick: () => forget(p.id, p.name) }, 'Forget')),
          openId === p.id ? detail(p, rows.find(r => r.id === p.id), store) : ''];
      }).flat(),
      !paired.length ? h('div', { class: 'muted small' }, 'None yet.') : '',
      h('div', { class: 'lib-head' }, h('b', { class: 'grow' }, 'Devices on this network')),
      ...fresh.map(p => h('div', { class: 'player-row' }, h('b', {}, p.name), h('span', { class: 'muted small' }, p.addrs[0]?.startsWith('usb:') ? ' USB cable' : ` ${p.addrs[0] || 'looking up the address…'}${p.addrs[0] ? ':' + p.port : ''}`), h('span', { class: 'grow' }),
        pairing?.id === p.id ? h('span', { class: 'paircode' }, pairing.code ? `Code ${pairing.code}: check the device shows the same, then press A or tap Pair on it` : p.addrs[0]?.startsWith('usb:') ? 'Connecting… on the device, allow bootleg-pod when Android asks' : 'Connecting…')
          : h('button', { class: 'btn primary', disabled: !!pairing || !p.addrs.length, title: p.addrs[0]?.startsWith('usb:') ? 'Pairs it, or connects a device paired before (it shows as itself afterwards)' : '', onclick: () => pair(p) }, p.addrs[0]?.startsWith('usb:') && paired.length ? 'Connect' : 'Pair'))),
      !fresh.length && !looking ? h('div', { class: 'muted small' }, 'No unpaired devices found. On the device: Settings → Pair with bootleg → On, on the same network as this computer; or connect an Android device with a USB cable.') : '');
  }
  const gb = n => n == null ? '?' : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
  const kv = (k, v) => v === '' || v == null ? '' : h('div', { class: 'kv' }, h('span', { class: 'muted' }, k), h('span', {}, v));
  // one device's page: what it says about itself, its profile (support level, notes), its storage, remote
  function detail(p, row, store) {
    const i = row?.info || {}, prof = matchProfile(profiles, i);
    return h('div', { class: 'device-detail' },
      !row?.online && !i.version ? h('div', { class: 'muted small' }, 'Not connected now: details appear when the device is on the network with Pair with bootleg on.') : '',
      kv('Name', i.name || p.name), kv('App', i.app ? `${i.app} ${i.version || ''}` : ''), kv('System', [i.os, i.model].filter(Boolean).join(' · ')),
      kv('Screen', i.screen?.[0] ? `${i.screen[0]} × ${i.screen[1]}${i.touch ? ', touch' : ''}${i.controller ? ', controller' : ''}` : ''), kv('Memory', i.memory_mb ? `${i.memory_mb} MB, ${i.cpus} cores` : ''),
      kv('Offers', (i.caps || []).map(c => ({ remote: 'remote control', sync: 'Wi-Fi sync' }[c] || c)).join(', ')),
      kv('Remote control', remotes?.connected(p.id) ? 'connected' : row?.online ? 'connecting…' : 'not connected'),
      prof ? h('div', { class: 'profile' }, h('b', {}, prof.name), ' ', h('span', { class: 'chip' }, SUPPORT_LABEL[prof.support] || prof.support), ' ', h('span', { class: 'chip' }, prof.tier === 'floor' ? 'lean (floor)' : 'full'),
        ...(prof.notes || []).map(n => h('div', { class: 'small' }, '• ', n.text, h('span', { class: 'muted' }, ` (${n.source})`)))) : h('div', { class: 'muted small' }, 'No profile for this kind of device yet.'),
      (i.storage || []).length ? h('div', {}, h('div', { class: 'muted small' }, 'Storage'), ...(i.storage || []).map(s => h('div', { class: 'small' }, `${s.paired ? s.name : s.label} — ${gb(s.free)} free of ${gb(s.total)}${s.paired ? ' · synced by bootleg (below, under Devices)' : ' · not set up for sync yet'}`))) : '',
      store.length ? '' : h('div', { class: 'muted small' }, 'Its synced storage appears in the list below with Sync when it is connected.'));
  }
  paint();
  // what the tabbed Devices page draws from (devices-tabs.js): the same data, its own layout
  return { el, shown: () => { if (!looking) look(); }, look, pair, forget, detail, onChange: f => { change = f; },
    data: () => ({ found, paired, rows, profiles, looking, pairing }) };
}
