// The mixer's arithmetic: keys, tempo matching, where a transition starts, what may be decoded whole.
import { keyInfo, keyName, keyRelation, matchRate, transitionStart, decodable, MAX_DECODE_SECONDS } from '../src/lib/mixer.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const near = (a, b, e = 1e-9) => Math.abs(a - b) < e;

t('keys parse in the usual spellings', JSON.stringify(['E m', 'F#m', 'c#min', 'Bb', 'Abmaj', 'x'].map(keyInfo)) === JSON.stringify([{ pc: 4, minor: true }, { pc: 6, minor: true }, { pc: 1, minor: true }, { pc: 10, minor: false }, { pc: 8, minor: false }, null]));
t('a key shifted by a tempo change is named', keyName('A m', 2) === 'Bm' && keyName('C', -1) === 'B' && keyName('?') === '');
t('key relations: same, relative, adjacent (fifths), clash', keyRelation('A m', 'Am') === 'same' && keyRelation('A m', 'C') === 'relative' && keyRelation('C', 'A m') === 'relative' && keyRelation('C', 'G') === 'adjacent' && keyRelation('C', 'F') === 'adjacent' && keyRelation('C', 'F#') === 'clash' && keyRelation('C', '') === null);
t('…and a pitch shift counts', keyRelation('C', 'B', 1) === 'same');
t('matchRate: the nearest of same, double and half time, within −20 / +25 %', near(matchRate(128, 124), 128 / 124) && near(matchRate(140, 70), 1) && near(matchRate(87, 174), 1) && near(matchRate(120, 60), 1) && near(matchRate(100, 120), 100 / 120) && near(matchRate(100, 160), 200 / 160));
t('matchRate: out of reach or unknown → 1', matchRate(100, 130) === 1 && matchRate(100, 140) === 1 && matchRate(0, 120) === 1 && matchRate(120, 0) === 1);
t('gapless starts the next track at the very end', transitionStart({ dur: 200, pos: 10 }) === 200);
t('a crossfade starts `xf` real seconds before the end (rate counts)', transitionStart({ dur: 200, pos: 10, xf: 8 }) === 192 && transitionStart({ dur: 200, pos: 10, xf: 8, rate: 1.05 }) === 200 - 8.4);
const bar = 240 / 120;   // 2 s at 120 BPM
t('with tempo matching it moves back to a bar line', transitionStart({ dur: 201, pos: 10, xf: 8, bpm: 120, onBar: true }) === Math.floor(193 / bar) * bar);
t('never in the past: a seek near the end starts it a moment from now', transitionStart({ dur: 200, pos: 199, xf: 8 }) === 199.25 && transitionStart({ dur: 200, pos: 199.9 }) === 200);
const track = (o = {}) => ({ kind: 'track', src: { size: 30e6 }, duration: 240, ...o });
t('an ordinary track may be decoded whole', decodable(track()));
t('a long one (a DJ mix) streams instead', !decodable(track({ duration: MAX_DECODE_SECONDS + 1 })) && !decodable(track({ duration: 0 }), MAX_DECODE_SECONDS + 60) && !decodable(track({ duration: 0, src: { size: 900e6 } })));
t('a stem set needs a mix or stems', decodable({ kind: 'render', mix: {}, stems: [] }) && decodable({ kind: 'render', mix: null, stems: [{}] }) && !decodable({ kind: 'render', mix: null, stems: [] }) && !decodable(null));
// ---- decoding and the player's loading races, on a stand-in audio context
{
  const { decodeItem, BufDeck } = await import('../src/lib/mixer.js'), { Player } = await import('../src/lib/player.js');
  const buffer = (ch, len, rate = 10) => { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate, getChannelData: c => d[c] }; };
  const made = { a: [1, 2, 3], b: [10, 20, 30, 40, 50], c: [100] }; let decodes = 0;
  const ctx = { createBuffer: (c, n, r) => buffer(c, n, r), decodeAudioData: async ab => { decodes++; const v = made[new TextDecoder().decode(ab)]; const x = buffer(1, v.length); x.getChannelData(0).set(v); return x; } };
  const src = n => ({ name: n, fetch: async () => new Response(n) });
  const out = await decodeItem(ctx, { kind: 'render', manifest: { stems_gain_db: {} }, stems: ['a', 'b', 'c'].map(n => ({ name: n, src: src(n) })) });
  t('stems of different lengths sum to the longest, in both channels', [0, 1].every(c => [...out.getChannelData(c)].join() === '111,22,33,40,50'), [...out.getChannelData(0)].join());
  const gain = () => ({ gain: { value: 0 }, frequency: {}, Q: {}, connect() {} }), dctx = { ...ctx, createBiquadFilter: gain, createGain: gain };
  const deck = new BufDeck(dctx, 'A', {}), item = { kind: 'track', src: src('a') }; decodes = 0;
  const [x, y] = await Promise.all([deck.load(item), deck.load(item)]); t('the same track asked for twice decodes once, and both callers see it loaded', x && y && decodes === 1 && deck.buf, `${x} ${y} ${decodes}`);
  // a slow fallback fetch for a track already left makes nothing, and listeners do not pile up
  const listeners = new Set(), audio = { readyState: 0, addEventListener: (e, f) => listeners.add(f), removeEventListener: (e, f) => listeners.delete(f), play: async () => {} };
  const p = Object.assign(Object.create(Player.prototype), { audio, _tok: 0, queue: [{ title: 'one' }, { title: 'two' }], index: 0, dj: false, _wantPlay: false, mode: 'element' });
  let release; const slow = new Promise(r => { release = r; }); let made1 = 0; const realCreate = URL.createObjectURL; URL.createObjectURL = () => 'blob:' + (++made1);
  await p._setSrc({ kind: 'remote', name: 'one.flac', url: () => 'u1', fetch: async () => { await slow; return new Response('x'); } }); const first = [...listeners][0]; first(); first();
  p.index = 1; await p._setSrc({ kind: 'remote', name: 'two.flac', url: () => 'u2' }); release(); await new Promise(r => setTimeout(r, 20)); clearTimeout(p._dog);
  t('one error listener at a time', listeners.size === 1, String(listeners.size));
  t('a late fallback for an earlier track leaves the new one alone', made1 === 0 && !p._blob && audio.src === 'u2', `${made1} ${p._blob} ${audio.src}`); URL.createObjectURL = realCreate;
  // picking another track while a stems-only set is still reading its clips: its stems are never decoded
  let clips; const decoded = [], el = { pause() {}, removeAttribute() {}, load() {} }, gp = { gain: { cancelScheduledValues() {}, setValueAtTime() {} } };
  const q = Object.assign(Object.create(Player.prototype), { _lt: 0, _tok: 0, ctx: { currentTime: 0 }, audio: el, audioEl: el, videoEl: el, elFade: gp, stemFade: gp, A: { pause() {}, fade: gp }, B: { pause() {}, fade: gp }, transition: { mode: 'off' }, queue: [], index: -1, dj: false, mode: 'element', stemPolicy: 'visualizer',
    hooks: { loadClips: () => new Promise(r => { clips = r; }) }, deck: { pause() {}, dispose() {}, load: async i => { decoded.push(i.title); return true; } }, videoOf: () => null, _invalidate() {}, _applyOut() {}, _media() {}, _emit() {}, _useEl() {}, _setSrc: async () => {} });
  const one = q._load({ kind: 'render', title: 'set', stems: [1] }); await q._load({ kind: 'track', title: 'next', src: {} }); clips(); const went = await one;
  t('a track picked while stems were on their way wins', went === false && !decoded.length && q.mode === 'element', JSON.stringify([went, decoded, q.mode]));
}
// ---- speed and key lock (the deck's varispeed, docs/plugins/DECKS.md)
{
  const { Player } = await import('../src/lib/player.js');
  const el = () => ({ playbackRate: 1, defaultPlaybackRate: 1, preservesPitch: true, paused: false, currentTime: 0, readyState: 4, play: async function () { this.paused = false; }, pause() { this.paused = true; } });
  const deck = (pos = 42) => ({ rate: 1, playing: true, pos: () => pos, setRate(r) { this.rate = r; }, pause() { this.playing = false; } });
  const make = o => Object.assign(Object.create(Player.prototype), { dj: false, speed: 1, keyLock: false, mode: 'element', main: null, video: null, queue: [{ title: 'one', src: {} }], index: 0, _invalidate() {}, _solo() {}, _emit() {}, _commit() {}, transition: { mode: 'gapless' }, _wantPlay: true, plan: null, ...o });
  const a = el(), v = el(), p = make({ audio: a, audioEl: a, videoEl: v });
  p.setSpeed(1.034);
  t('speed sets both media elements, and their default so a new track keeps it', a.playbackRate === 1.034 && a.defaultPlaybackRate === 1.034 && v.playbackRate === 1.034);
  t('without key lock the pitch moves with the speed, like a deck', a.preservesPitch === false && v.preservesPitch === false);
  p.setSpeed(3); t('speed stays within 50–150 %', p.speed === 1.5); p.setSpeed(0.1); t('…at both ends', p.speed === 0.5); p.setSpeed(1);
  const b = el(), D = deck(), q = make({ audio: b, audioEl: b, videoEl: el(), mode: 'buf', main: D });
  q.setSpeed(0.95); t('on a decoded deck the speed is the deck\'s rate', D.rate === 0.95 && q.mode === 'buf');
  const r = make({ audio: el(), audioEl: el(), videoEl: el(), dj: true });
  t('DJ mode refuses it (each deck has its own tempo)', r.setSpeed(1.1) === false && r.speed === 1 && r._rate() === 1);
  // key lock away from normal speed: the element keeps the track (only it can stretch time)
  const c = el(), D2 = deck(42), it = { title: 'one', src: {} }, k = make({ audio: c, audioEl: c, videoEl: el(), mode: 'buf', main: D2, queue: [it], _elItem: it });
  k.speed = 1.05; k.setKeyLock(true); await new Promise(res => setTimeout(res, 0));
  t('key lock moves a decoded track back onto the element, in place and playing', k.mode === 'element' && c.currentTime === 42 && !D2.playing && !c.paused && c.preservesPitch === true, JSON.stringify({ mode: k.mode, at: c.currentTime }));
  let promoted = 0; const e2 = el(); e2.currentTime = 10; e2.duration = NaN; const kk = make({ audio: e2, audioEl: e2, videoEl: el(), ctx: { currentTime: 0 }, speed: 1.05, keyLock: true, _promote() { promoted++; } });
  kk._tick(); t('…and while it is on, a track is not moved onto a deck', promoted === 0);
  kk.speed = 1; kk._tick(); t('at normal speed key lock changes nothing: tracks move onto decks as usual', promoted === 1);
}
// ---- auto pause (the deck's single play): at the end of a track the next one is cued, paused, in the shuffled order
{
  const { Player } = await import('../src/lib/player.js');
  const calls = [], q3 = [{ title: 'a' }, { title: 'b' }, { title: 'c' }];
  const make = o => Object.assign(Object.create(Player.prototype), { dj: false, queue: q3, index: 0, order: [0, 2, 1], repeat: 'off', shuffle: true, autoPause: false, _invalidate() { calls.push('invalidate'); }, _emit() {}, _playCurrent() { calls.push('play ' + this.index); }, _cueCurrent() { calls.push('cue ' + this.index); }, _rebuild() { calls.push('rebuild'); }, stop() { calls.push('stop'); }, ...o });
  const p = make({}); p._ended(); t('without it, the next track plays', calls.join() === 'play 2', calls.join());
  calls.length = 0; const ap = make({}); ap.setAutoPause(true); ap._ended();
  t('with it, the next track in the order is cued, not played, and the shuffle is not redone', ap.autoPause && calls.join() === 'invalidate,cue 2', calls.join());
  calls.length = 0; const last = make({ index: 1, autoPause: true }); last._ended(); t('…and at the end of the queue it stops, as before', calls.join() === 'stop', calls.join());
  calls.length = 0; const one = make({ autoPause: true, repeat: 'one', seek() { calls.push('seek'); }, play() { calls.push('again'); } }); one._ended(); t('…repeat one still repeats', calls.join() === 'seek,again', calls.join());
  let promoted = 0; const e = { currentTime: 10, paused: false, duration: NaN }; const tk = make({ autoPause: true, audio: e, audioEl: e, mode: 'element', ctx: { currentTime: 0 }, transition: { mode: 'gapless' }, _wantPlay: true, plan: null, speed: 1, keyLock: false, video: null, localOut: true, _commit() {}, _promote() { promoted++; } });
  Object.defineProperty(tk, 'playing', { get: () => true }); tk._tick(); t('…and nothing is prepared to follow (no gapless or crossfade)', promoted === 0 && !tk.plan);
}
// ---- what playback came from (player.from: the CD deck follows a playlist) and loading a list cued (the deck's disc)
{
  const { Player } = await import('../src/lib/player.js');
  const calls = [], a = { title: 'a' }, b = { title: 'b' }, c = { title: 'c' };
  const make = o => Object.assign(Object.create(Player.prototype), { dj: false, queue: [], index: -1, order: [], shuffle: false, from: null, _invalidate() {}, _emit() {}, _playCurrent() { calls.push('play ' + this.item?.title); }, _cueCurrent(at) { calls.push('cue ' + this.item?.title + ' ' + at); return true; }, ...o });
  const p = make({}), pl = { kind: 'playlist', name: 'Mix', items: [a, b] };
  await p.playList([a, b], 1, pl); t('playing a playlist remembers it', p.from === pl && p.item === b);
  await p.playList([c], 0); t('…playing anything else forgets it', p.from === null);
  await p.playNow([a, b], 0, pl); t('…and playing it now (keeping the queue) remembers it too', p.from === pl && p.queue.length === 3 && p.item === a, p.queue.map(x => x.title).join());
  calls.length = 0; const ok = await p.loadList([b, c], 1, 12); t('loadList makes a list the queue with a track cued, not playing, and keeps where it came from', ok && p.item === c && calls.join() === 'cue c 12' && p.from === pl, calls.join());
}
console.log(bad ? `\n${bad} FAILED` : '\nall mixer tests pass'); process.exit(bad ? 1 : 0);
