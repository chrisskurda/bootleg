// Devices → paired devices and devices on this network (src/lib/link.js). One pairing per device (owner, 2026-11-28):
// pairing brings remote control with it (remote-link.js), and later Wi-Fi sync and updates. Pairing shows a code on both
// screens and needs a press or tap on the device; nothing pairs without it. A paired device's synced storage (internal
// or a card) is shown with it, matched by the device id it records on that storage (.bootleg/players/<id>.toml).
// Desktop app only.
import { linkAvailable, browsePlayers, pairedPlayers, forgetPlayer, pairPlayer } from './link.js';

export function initPlayers({ h, toast, remotes = null, media = () => [] }) {
  const el = h('div', { class: 'lib-card players' });
  let found = [], paired = [], looking = false, pairing = null;      // pairing: { id, code, name } while waiting for the press
  remotes?.onChange(() => paint());
  async function look() {
    if (looking) return; looking = true; paint();
    try { [found, paired] = await Promise.all([browsePlayers(4), pairedPlayers()]); }
    catch (e) { toast('Devices: ' + (e.message || e), true); }
    looking = false; paint();
  }
  async function pair(p) {
    const addr = `${p.addrs[0]}:${p.port}`; pairing = { id: p.id, code: '', name: p.name }; paint();
    try { const name = await pairPlayer(addr, c => { pairing = { id: p.id, ...c }; paint(); }); toast(`Paired with ${name}: remote control is on whenever it's on the network`); remotes?.refresh(); }
    catch (e) { toast(String(e.message || e), true); }
    pairing = null; await look();
  }
  async function forget(id, name) {
    try { await forgetPlayer(id); remotes?.refresh(); toast(`Forgot ${name}. Also forget this computer on the device (Settings → Paired computers).`); } catch (e) { toast(String(e.message || e), true); }
    await look();
  }
  const storageOf = id => media().filter(m => m.paired && (m.players || []).some(p => p.id === id)).map(m => m.name || m.label);
  function paint() {
    if (!linkAvailable()) { el.replaceChildren(h('div', { class: 'muted small' }, 'Pairing devices needs the bootleg desktop app.')); return; }
    const fresh = found.filter(f => !paired.some(p => p.id === f.id));
    el.replaceChildren(
      h('div', { class: 'lib-head' }, h('b', { class: 'grow' }, 'Paired devices'), h('button', { class: 'btn', disabled: looking, onclick: look }, looking ? 'Looking…' : 'Look again')),
      h('div', { class: 'muted small' }, 'A paired device can control bootleg (remote control) whenever both are on the network; Wi-Fi sync will come with the same pairing. Pairing is encrypted and needs a press or tap on the device.'),
      ...paired.map(p => {
        const on = found.find(f => f.id === p.id), live = remotes?.connected(p.id), store = storageOf(p.id);
        return h('div', { class: 'player-row' }, h('b', {}, p.name),
          h('span', { class: 'muted small' }, on ? ` on the network (${on.addrs[0] || '?'})` : ' not on the network now'),
          live ? h('span', { class: 'chip' }, 'remote connected') : '',
          store.length ? h('span', { class: 'muted small' }, ` · synced storage: ${store.join(', ')}`) : '',
          h('span', { class: 'grow' }), h('button', { class: 'link small', onclick: () => forget(p.id, p.name) }, 'Forget'));
      }),
      !paired.length ? h('div', { class: 'muted small' }, 'None yet.') : '',
      h('div', { class: 'lib-head' }, h('b', { class: 'grow' }, 'Devices on this network')),
      ...fresh.map(p => h('div', { class: 'player-row' }, h('b', {}, p.name), h('span', { class: 'muted small' }, ` ${p.addrs[0] || 'looking up the address…'}${p.addrs[0] ? ':' + p.port : ''}`), h('span', { class: 'grow' }),
        pairing?.id === p.id ? h('span', { class: 'paircode' }, pairing.code ? `Code ${pairing.code}: check the device shows the same, then press A or tap Pair on it` : 'Connecting…')
          : h('button', { class: 'btn primary', disabled: !!pairing || !p.addrs.length, onclick: () => pair(p) }, 'Pair'))),
      !fresh.length && !looking ? h('div', { class: 'muted small' }, 'No unpaired devices found. On the device: Settings → Pair with bootleg → On, on the same network as this computer.') : '');
  }
  paint();
  return { el, shown: () => { if (!looking) look(); } };
}
