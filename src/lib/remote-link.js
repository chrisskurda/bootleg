// Remote control of paired devices (docs: bootleg-pod contracts/link_protocol.md): with the desktop app open, every
// device paired on the Devices page is connected over the encrypted link and can drive the player, with no extension
// or setting to turn on: pairing brings remote control with it (owner, 2026-11-28). The protocol is remote-bridge.js.
// The paired list is looked up again every PLAYERS_EVERY_MS, so pairing or forgetting a device takes effect by itself.
import { Bridge } from './remote-bridge.js';
import { linkAvailable, pairedPlayers, LinkSocket } from './link.js';

const PLAYERS_EVERY_MS = 10000;

export function startRemoteLinks({ player, viz }) {
  const bridges = new Map(), listeners = new Set();
  const notify = () => listeners.forEach(f => f());
  async function sync() {
    let peers; try { peers = await pairedPlayers(); } catch { return; }
    const want = new Set(peers.map(p => p.id));
    for (const [id, x] of bridges) if (!want.has(id)) { x.b.dispose(); bridges.delete(id); }
    for (const p of peers) {
      if (bridges.has(p.id)) continue;
      const b = new Bridge({ player, viz, url: 'link:' + p.id, socket: () => new LinkSocket(p.id) });
      bridges.set(p.id, { b, name: p.name }); b.start();
    }
    notify();
  }
  if (!linkAvailable()) return { connected: () => false, onChange: () => () => {}, refresh: () => {} };
  sync(); setInterval(() => { sync(); notify(); }, PLAYERS_EVERY_MS);
  return {
    /** whether the paired device with this id has a remote session now */
    connected: id => !!bridges.get(id)?.b.open,
    onChange: f => { listeners.add(f); return () => listeners.delete(f); },
    refresh: sync,
  };
}
