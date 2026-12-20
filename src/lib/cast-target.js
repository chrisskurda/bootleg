// This computer as a cast target (src-tauri/src/link_target.rs; link protocol §6b of bootleg-pod): a paired bootleg-pod hands
// over tracks and controls playback. The Rust side receives, checks and keeps the files; this plays them in the player and
// reports what the player is doing. Off until the user turns it on (Settings → Casting).
const T = () => window.__TAURI__?.core;
const nan = x => (Number.isFinite(x) ? x : 0);
export function createCastTarget({ player, itemForPath, addPaths, playNow, toast, ask }) {
  let on = false, timer = null, lastId = null, ids = new Map();      // ids: item → the sender's track id
  const state = () => {
    const it = player.item, id = it && ids.get(it) || null;
    return { id, playing: !!player.playing, pos: nan(player.pos()), dur: nan(player.dur()), volume: Math.round(nan(player.volume) * 100), ended: !it, queue: player.queue.slice(Math.max(0, player.index)).map(x => ids.get(x)).filter(Boolean) };
  };
  const report = () => { T().invoke('cast_target_state', { state: state() }).catch(() => {}); const id = ids.get(player.item) || null; if (lastId && lastId !== id) T().invoke('cast_target_done', { id: lastId }).catch(() => {}); lastId = id; };
  async function track(e) {
    await addPaths([e.path]); const item = itemForPath(e.path); if (!item) return toast('bootleg could not open a cast track', true);
    ids.set(item, e.id);
    if (e.mode === 'play') await playNow([item]); else player.enqueue([item], e.mode === 'next');
    report();
  }
  function cmd(c, v) {
    const p = player;
    ({ play: () => p.play(), pause: () => p.pause(), toggle: () => p.toggle(), next: () => p.next(), prev: () => p.prev(), stop: () => p.pause(),
       seek: () => p.seek(v), volume: () => p.setVolume(Math.max(0, Math.min(1, v / 100))),
       clear: () => { for (let i = p.queue.length - 1; i >= 0; i--) if (ids.has(p.queue[i]) && i !== p.index) p.remove(i); } })[c]?.();
    report();
  }
  async function start() {
    if (on || !T()) return; on = true;
    const ch = new (window.__TAURI__.core.Channel)();
    ch.onmessage = async e => {
      try {
        if (e.kind === 'pair') { const yes = await ask(`“${e.name}” wants to cast to this computer.\nIts screen shows the code ${e.code}. Does that match?`); T().invoke('cast_target_answer', { yes }); }
        else if (e.kind === 'pairend') ask.close?.();
        else if (e.kind === 'track') await track(e);
        else if (e.kind === 'cmd') cmd(e.cmd, e.value);
        else if (e.kind === 'sender') toast(e.connected ? `${e.name} is casting here` : `${e.name} disconnected`);
      } catch (err) { toast(String(err?.message || err), true); }
    };
    try { await T().invoke('cast_target_start', { onEvent: ch }); } catch (err) { on = false; toast('Casting here is off: ' + err, true); return; }
    player.addEventListener('change', report); timer = setInterval(() => { if (player.playing) report(); }, 1000);
  }
  function stop() { if (!on) return; on = false; clearInterval(timer); player.removeEventListener('change', report); T()?.invoke('cast_target_stop').catch(() => {}); }
  return { apply: want => (want ? start() : stop()), get on() { return on; }, senders: () => T().invoke('cast_target_senders'), forget: id => T().invoke('cast_target_forget', { id }) };
}
