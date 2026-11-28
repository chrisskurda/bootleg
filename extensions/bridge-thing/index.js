// bootleg extension: Car Thing bridge. The protocol lives in bridge.js; this file only wires it to the extension API.
// It drives two kinds of remote with the same protocol:
//   * the bridgething desktop app for a Car Thing, at the addresses in the setting (comma or space separated);
//   * every bootleg-pod handheld paired on the Devices page, over the encrypted link (api.link, desktop app only).
// Paired players are looked up again every 10 s, so pairing or forgetting one takes effect without restarting this.
import { Bridge, BRIDGE_URL } from './bridge.js';
export const addresses = s => String(s || '').split(/[\s,]+/).map(x => x.trim()).filter(x => /^wss?:\/\//.test(x));
const PLAYERS_EVERY_MS = 10000;
export function activate(api) {
  const list = addresses(api.settings.get('url', BRIDGE_URL)), urls = list.length ? list : [BRIDGE_URL];
  const bridges = new Map(urls.map(url => [url, { label: url.replace(/^wss?:\/\//, '').replace(/[/?].*$/, ''), b: new Bridge({ player: api.player, viz: api.viz, url }) }]));
  bridges.forEach(x => x.b.start());
  // handhelds: one bridge per paired player, keyed link:<id>
  const syncPlayers = async () => {
    if (!api.link) return;
    let players; try { players = await api.link.players(); } catch { return; }
    const want = new Set(players.map(p => 'link:' + p.id));
    for (const [k, x] of bridges) if (k.startsWith('link:') && !want.has(k)) { x.b.dispose(); bridges.delete(k); }
    for (const p of players) { const k = 'link:' + p.id; if (bridges.has(k)) continue; const b = new Bridge({ player: api.player, viz: api.viz, url: k, socket: () => api.link.socket(p.id) }); bridges.set(k, { label: p.name, b }); b.start(); }
  };
  syncPlayers(); const timer = setInterval(syncPlayers, PLAYERS_EVERY_MS);
  return {
    stop: () => { clearInterval(timer); bridges.forEach(x => x.b.dispose()); },
    status: () => [...bridges.values()].map(x => `${x.label}: ${x.b.open ? 'connected' : 'waiting'}`).join(' · '),
  };
}
