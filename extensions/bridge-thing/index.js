// bootleg extension: Car Thing bridge. The protocol lives in the app (src/lib/remote-bridge.js); this file wires it to
// the bootleg-bridge-thing desktop app for a Car Thing, at the addresses in the setting (comma or space separated).
// bootleg-pod devices don't go through here: pairing one on the Devices page brings remote control with it.
import { Bridge, BRIDGE_URL } from './bridge.js';
export const addresses = s => String(s || '').split(/[\s,]+/).map(x => x.trim()).filter(x => /^wss?:\/\//.test(x));
export function activate(api) {
  const list = addresses(api.settings.get('url', BRIDGE_URL)), urls = list.length ? list : [BRIDGE_URL];
  const bridges = urls.map(url => new Bridge({ player: api.player, viz: api.viz, url }));
  bridges.forEach(b => b.start());
  const host = u => u.replace(/^wss?:\/\//, '').replace(/[/?].*$/, '');
  return {
    stop: () => bridges.forEach(b => b.dispose()),
    status: () => bridges.map((b, i) => `${host(urls[i])}: ${b.open ? 'connected' : 'waiting'}`).join(' · '),
  };
}
