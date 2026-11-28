// Devices → Players on this network: bootleg-pod handhelds found over mDNS (src/lib/link.js). Pair one: both screens show
// the same code, and the user presses A on the player; nothing is paired without that press. Paired players are what
// the Car Thing bridge extension connects to (encrypted) when it is on. Desktop app only.
import { linkAvailable, browsePlayers, pairedPlayers, forgetPlayer, pairPlayer } from './link.js';

export function initPlayers({ h, toast }) {
  const el = h('div', { class: 'lib-card players' });
  let found = [], paired = [], looking = false, pairing = null;      // pairing: { id, code, name } while waiting for the press
  async function look() {
    if (looking) return; looking = true; paint();
    try { [found, paired] = await Promise.all([browsePlayers(4), pairedPlayers()]); }
    catch (e) { toast('Players: ' + (e.message || e), true); }
    looking = false; paint();
  }
  async function pair(p) {
    const addr = `${p.addrs[0]}:${p.port}`; pairing = { id: p.id, code: '', name: p.name }; paint();
    try { const name = await pairPlayer(addr, c => { pairing = { id: p.id, ...c }; paint(); }); toast(`Paired with ${name}`); }
    catch (e) { toast(String(e.message || e), true); }
    pairing = null; await look();
  }
  async function forget(id, name) {
    try { await forgetPlayer(id); toast(`Forgot ${name}. Also forget this computer on the player (Settings → Paired computers).`); } catch (e) { toast(String(e.message || e), true); }
    await look();
  }
  function paint() {
    if (!linkAvailable()) { el.replaceChildren(h('div', { class: 'muted small' }, 'Players on the network need the bootleg desktop app.')); return; }
    const away = paired.filter(p => !found.some(f => f.id === p.id));
    el.replaceChildren(
      h('div', { class: 'lib-head' }, h('b', { class: 'grow' }, 'Players on this network'), h('button', { class: 'btn', disabled: looking, onclick: look }, looking ? 'Looking…' : 'Look again')),
      h('div', { class: 'muted small' }, 'bootleg-pod handhelds with Remote switched on. Pairing is encrypted and needs a press on the player; paired players are controlled by the Car Thing bridge extension (Settings → Extensions).'),
      ...found.map(p => h('div', { class: 'player-row' }, h('b', {}, p.name), h('span', { class: 'muted small' }, ` ${p.addrs[0] || '?'}:${p.port}`), h('span', { class: 'grow' }),
        pairing?.id === p.id ? h('span', { class: 'paircode' }, pairing.code ? `Code ${pairing.code}: check the player shows the same, then press A on it` : 'Connecting…')
          : p.paired ? [h('span', { class: 'chip' }, 'paired'), h('button', { class: 'link small', onclick: () => forget(p.id, p.name) }, 'Forget')]
          : h('button', { class: 'btn primary', disabled: !!pairing || !p.addrs.length, onclick: () => pair(p) }, 'Pair'))),
      !found.length && !looking ? h('div', { class: 'muted small' }, 'None found. On the handheld: Settings → Remote control of bootleg → On, on the same network as this computer.') : '',
      ...away.map(p => h('div', { class: 'player-row' }, h('b', {}, p.name), h('span', { class: 'muted small' }, ' paired, not on the network now'), h('span', { class: 'grow' }), h('button', { class: 'link small', onclick: () => forget(p.id, p.name) }, 'Forget'))));
  }
  paint();
  return { el, shown: () => { if (!found.length && !looking) look(); } };
}
