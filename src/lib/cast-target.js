// This computer as a cast target (src-tauri/src/link_target.rs; link protocol §6b of bootleg-pod): a paired bootleg-pod hands
// over tracks and controls playback. The Rust side receives, checks and keeps the files; this plays them in the player and
// reports what the player is doing. Off until the user turns it on (Settings → Casting).
const T = () => window.__TAURI__?.core;
const nan = x => (Number.isFinite(x) ? x : 0);
// The question when a new player asks to pair: the code to compare, and what to grant. Resolves { grant, hours }.
function choose(name, code, doc = document) {
  return new Promise(resolve => {
    const d = doc.createElement('dialog'); d.id = 'castPairDialog';
    const el = (t, text, attrs = {}) => { const e = doc.createElement(t); if (text) e.textContent = text; Object.assign(e, attrs); return e; };
    const hours = el('select', '', { id: 'castGuestHours' }); for (const n of [1, 4, 24]) hours.append(el('option', n === 1 ? '1 hour' : n + ' hours', { value: String(n), selected: n === 4 }));
    const done = (grant) => { d.close(); d.remove(); resolve({ grant, hours: +hours.value }); };
    const btn = (label, grant, id) => el('button', label, { className: 'btn', id, onclick: () => done(grant) });
    d.append(el('h3', `“${name}” wants to cast here`), el('p', `Its screen shows the code ${code}. Does that match?`),
      el('p', 'Guest: it can play music here for a while, and what it plays is not kept. Permanent: this computer remembers it.'),
      el('p', '', {}), hours, el('div', '', { style: 'margin-top:12px;display:flex;gap:8px' }));
    d.lastChild.append(btn('Guest', 'guest', 'castGuest'), btn('Permanent', 'permanent', 'castPermanent'), btn('Refuse', 'no', 'castRefuse'));
    d.addEventListener('cancel', e => { e.preventDefault(); done('no'); });
    d.addEventListener('close-from-host', () => done('no'));
    doc.body.append(d); d.showModal();
  });
}
export function createCastTarget({ player, itemForPath, addPaths, playNow, toast }) {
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
        if (e.kind === 'pair') { const { grant, hours } = await choose(e.name, e.code); T().invoke('cast_target_answer', { grant, hours }); }
        else if (e.kind === 'pairend') document.getElementById('castPairDialog')?.dispatchEvent(new Event('close-from-host'));
        else if (e.kind === 'gone') { for (let i = player.queue.length - 1; i >= 0; i--) { const id = ids.get(player.queue[i]); if (id && e.ids.includes(id)) { if (i === player.index) player.pause(); player.remove(i); } } toast('A guest left; what it cast is gone'); }
        else if (e.kind === 'track') await track(e);
        else if (e.kind === 'cmd') cmd(e.cmd, e.value);
        else if (e.kind === 'sender') toast(e.connected ? `${e.name} is casting here` : `${e.name} disconnected`);
      } catch (err) { toast(String(err?.message || err), true); }
    };
    try { await T().invoke('cast_target_start', { onEvent: ch }); } catch (err) { on = false; toast('Casting here is off: ' + err, true); return; }
    player.addEventListener('change', report); timer = setInterval(() => { if (player.playing) report(); }, 1000);
  }
  function stop() { if (!on) return; on = false; clearInterval(timer); player.removeEventListener('change', report); T()?.invoke('cast_target_stop').catch(() => {}); }
  return { apply: want => (want ? start() : stop()), get on() { return on; }, senders: () => T().invoke('cast_target_senders'), window: open => T().invoke('cast_target_window', { open }), windowLeft: () => T().invoke('cast_target_window_left'), forget: id => T().invoke('cast_target_forget', { id }) };
}
