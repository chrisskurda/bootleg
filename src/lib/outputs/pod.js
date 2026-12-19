// bootleg-pod output (desktop app): plays on a handheld or TV running bootleg-pod with Cast target on. The file goes through
// the encrypted link (link protocol §6b), not a URL: the player never fetches an address from here. Rust: src-tauri/src/link_cast.rs.
const T = () => window.__TAURI__?.core;
const notice = (kind, detail) => window.dispatchEvent(new CustomEvent('bootleg-pod-cast', { detail: { kind, ...detail } }));
export const pod = {
  id: 'pod', name: 'bootleg-pod',
  async discover({ timeoutMs = 3000 } = {}) {
    if (!T()) return [];
    const found = await T().invoke('link_browse', { secs: Math.max(1, Math.round(timeoutMs / 1000)) });
    // a player says in its announcement that it can cast; whether Cast target is on is checked when it is used
    return found.filter(p => (p.caps || '').split(',').includes('cast') && p.port).map(p => ({ id: p.id, name: p.name, plugin: 'pod', paired: p.paired, addr: `${p.addrs[0]}:${p.port}` }));
  },
  async _pair(d) {
    if (d.paired) return;
    const onCode = new (window.__TAURI__.core.Channel)(); onCode.onmessage = c => notice('code', { name: c.name, code: c.code });
    await T().invoke('link_pair', { addr: d.addr, onCode }); d.paired = true; notice('paired', { name: d.name });
  },
  async play(d, m) {
    if (!m.path) throw new Error('Only files on this computer can be sent to a player (open the track from a folder here)');
    await pod._pair(d);
    await T().invoke('cast_send', { id: d.id, path: m.path, meta: { title: m.title || null, artist: m.artist || null, album: m.album || null, secs: m.duration || null }, mode: 'play' });
  },
  pause: d => T().invoke('cast_cmd', { id: d.id, cmd: 'pause' }),
  resume: d => T().invoke('cast_cmd', { id: d.id, cmd: 'play' }),
  stop: d => T().invoke('cast_cmd', { id: d.id, cmd: 'stop' }),
  seek: (d, s) => T().invoke('cast_cmd', { id: d.id, cmd: 'seek', value: Math.max(0, +s || 0) }),
  volume: (d, v) => T().invoke('cast_cmd', { id: d.id, cmd: 'volume', value: Math.round(Math.max(0, Math.min(1, v)) * 100) }),
  async status(d) { const c = await T().invoke('cast_state', { id: d.id }); const s = c?.state; return s ? { state: s.ended ? 'stopped' : s.playing ? 'playing' : 'paused', pos: s.pos, dur: s.dur } : { state: 'stopped', pos: 0, dur: 0 }; },
};
