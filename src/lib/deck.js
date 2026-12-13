// The CD deck (docs/plugins/DECKS.md): a front panel over the player, modeled on broadcast CD players. These are its pure
// parts, tested without a page (tests/deck.test.mjs): time code to the frame, what the display shows, the keypad, the track
// grid, the varispeed ranges and the level meter, and (phase 2) the cues: slots, auto cue, review and intro scan. deck-ui.js
// draws them.

export const FPS = 75;                                   // a CD's frames per second: the display counts to the frame
export const SEGMENTS = 'abcdefg';
export const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '' };
export const TIME_MODES = ['elapsed', 'remain', 'total', 'cue'];      // cue: the time to the stop cue, when there is one
export const LEDS = { amber: 'Amber', red: 'Red', green: 'Green', blue: 'Blue' };
// Varispeed ranges in percent. ±8 is the Technics SL-P1200's, ±10 the Studer D730's; 50 means the wide 50–150 % range.
export const RANGES = [8, 10, 16, 50];
export const DEFAULT_RANGE = 8;                          // owner, 2026-12-12
// The meter's segments, in dBFS: finer near the top, where levels are read.
export const METER_DB = [-40, -36, -32, -28, -25, -22, -19, -16, -14, -12, -10, -8, -7, -6, -5, -4, -3, -2, -1, 0];

const p2 = n => String(n).padStart(2, '0');

// seconds → ['MM', 'SS', 'FF'] (frames, 0–74). Minutes run past 99 only as their last two digits, as on a deck.
export function timecode(s) {
  s = Math.max(0, +s || 0); let t = Math.floor(s), f = Math.floor((s - t) * FPS + 1e-6);
  if (f >= FPS) { t += 1; f = 0; }
  return [p2(Math.floor(t / 60) % 100), p2(t % 60), p2(f)];
}

// What the time display shows. `mode`: elapsed | remain (to the end of this track) | total (to the end of the queue) | cue
// (to the stop cue; without one, as remain). `disc` counts across the queue, as a CD player's disc time counts across the disc.
export function shownTime({ pos = 0, dur = 0, mode = 'elapsed', disc = false, before = 0, total = 0, stop = null }) {
  if (mode === 'cue' && stop != null) return { secs: Math.max(0, stop - pos), minus: true };
  if (mode === 'total') return { secs: Math.max(0, total - before - pos), minus: true };
  if (mode === 'remain' || mode === 'cue') return { secs: Math.max(0, disc ? total - before - pos : dur - pos), minus: true };
  return { secs: disc ? before + pos : pos, minus: false };
}
// The end-of-music warning: the time flashes for the last 15 seconds before the stop cue, or before the end of the track
// (Studer: 15 s before the pause).
export const EOM_SECONDS = 15;
export const eom = ({ pos, dur, playing, stop = null }) => { const end = stop != null && stop > pos ? stop : dur; return !!playing && end > 0 && end - pos <= EOM_SECONDS; };

// Durations → the time before the current track and the whole disc. `unknown` says a length is missing, so the totals
// would be wrong (`unknownBefore`: one before this track): the display shows dashes then. `cur` is the current track's length
// from the player, when it knows it; `lenOf` a track's length (the deck adds the lengths it has seen played).
export function discTimes(tracks, index, cur = 0, lenOf = t => +(t && t.duration) || 0) {
  let before = 0, total = 0, unknown = false, unknownBefore = false;
  tracks.forEach((t, i) => { const d = lenOf(t) || (i === index ? +cur || 0 : 0); if (!d) { unknown = true; if (i < index) unknownBefore = true; } total += d; if (i < index) before += d; });
  return { before, total, unknown, unknownBefore };
}
export const queueTimes = (queue, index) => { const { before, total } = discTimes(queue, index); return { before, total }; };

// ---- the disc: what the deck counts across and its keys move through, like the disc in a CD player. `follow`: auto (the
// playlist playback came from, else the track's album), album, playlist or queue. An album with more than one disc counts
// one disc, as a CD player does; a track with no album (or a stem set) falls back to the queue.
export const FOLLOW = ['auto', 'album', 'playlist', 'queue'];
export function albumDisc(album, item) {
  const discs = new Set(album.map(t => +t.disc || 0)); if (discs.size < 2) return { tracks: album, disc: 0, discs: 1 };
  return { tracks: album.filter(t => (+t.disc || 0) === (+item.disc || 0)), disc: +item.disc || 0, discs: discs.size };
}
export function pickDisc({ follow = 'auto', item, queue = [], index = -1, from = null, album = null }) {
  const queueDisc = { kind: 'queue', name: '', tracks: queue, index, disc: 0, discs: 1 };
  if (!item) return queueDisc;
  const pl = from && from.kind === 'playlist' && (from.items || []).includes(item) ? { kind: 'playlist', name: from.name || '', tracks: from.items, index: from.items.indexOf(item), disc: 0, discs: 1 } : null;
  const ad = album && album.length && album.includes(item) ? albumDisc(album, item) : null, al = ad && ad.tracks.includes(item) ? { kind: 'album', name: item.album || '', ...ad, index: ad.tracks.indexOf(item) } : null;
  const want = FOLLOW.includes(follow) ? follow : 'auto';
  if (want === 'queue') return queueDisc;
  if (want === 'playlist') return pl || queueDisc;
  if (want === 'album') return al || queueDisc;
  return pl || al || queueDisc;
}
// The number a track carries on the disc: its track number on an album (when the tags have one), else its place.
export const trackNo = (disc, i) => (disc.kind === 'album' && +disc.tracks[i]?.track > 0 ? +disc.tracks[i].track : i + 1);
// A number typed on the keypad → the place on the disc (-1: none). On an album it is the track number.
export function placeOf(disc, n) {
  if (disc.kind === 'album' && disc.tracks.some(t => +t.track > 0)) return disc.tracks.findIndex(t => +t.track === n);
  return n >= 1 && n <= disc.tracks.length ? n - 1 : -1;
}

// ---- the keypad: a track number, then minutes, seconds and frames (*Time* moves to the next field), *Enter* goes there.
export const FIELDS = ['track', 'min', 'sec', 'frame'];
export const entryStart = () => ({ f: 0, v: ['', '', '', ''] });
export function entryDigit(e, d) { e = e ? { f: e.f, v: e.v.slice() } : entryStart(); e.v[e.f] = (e.v[e.f] + d).slice(e.f ? -2 : -3); return e; }
export function entryNext(e) { e = e ? { f: e.f, v: e.v.slice() } : { f: 0, v: ['', '', '', ''] }; e.f = (e.f + 1) % FIELDS.length; return e; }
// → { index, at } or { error }. `count` tracks on the disc; `durOf(i)` a track's length if known (0 = unknown, allowed);
// `place(n)` the place of track number n (on an album the number is the track's own), -1 when there is none.
export function entryTarget(e, { index, count, durOf = () => 0, place = n => (n >= 1 && n <= count ? n - 1 : -1), numberOf = i => i + 1 }) {
  if (!e) return { error: 'nothing entered' };
  if (!count) return { error: 'nothing in the queue' };
  const n = e.v[0] === '' ? numberOf(index) : +e.v[0], at0 = e.v[0] === '' ? index : place(n);
  if (at0 < 0) return { error: `there is no track ${n}` };
  const mm = +e.v[1] || 0, ss = +e.v[2] || 0, ff = +e.v[3] || 0;
  if (ss > 59) return { error: 'seconds go up to 59' };
  if (ff >= FPS) return { error: `frames go up to ${FPS - 1}` };
  const at = mm * 60 + ss + ff / FPS, d = durOf(at0);
  if (d && at >= d) return { error: `track ${n} is only ${timecode(d).slice(0, 2).join(':')} long` };
  return { index: at0, at };
}

// ---- the track grid: 20 cells, the page of the queue the current track is on
export function grid(index, count, size = 20, numberOf = i => i + 1) {
  const page = Math.max(0, Math.floor(Math.max(0, index) / size)) * size;
  return Array.from({ length: size }, (_, k) => { const i = page + k; return { i, n: i < count ? numberOf(i) : i + 1, has: i < count, current: i === index, played: i < index }; });
}

// ---- varispeed
export function rangeLimits(r) { return r >= 50 ? { min: -50, max: 50, step: 1 } : { min: -r, max: r, step: 0.1 }; }
export function clampSpeed(pct, r) { const { min, max, step } = rangeLimits(r); const v = Math.max(min, Math.min(max, +pct || 0)); return Math.round(v / step) * step; }
export const speedText = (pct, r) => (pct > 0 ? '+' : pct < 0 ? '−' : '±') + Math.abs(pct).toFixed(r >= 50 ? 0 : 1) + '%';
export const pctOf = rate => Math.round((rate - 1) * 1000) / 10;

// ---- level meter
export const toDb = peak => (peak > 0 ? 20 * Math.log10(peak) : -Infinity);
// how many segments light for a level, and which one holds the peak (-1: none)
export function meterLit(db, peakDb) {
  const lit = METER_DB.filter(d => db >= d).length, hold = METER_DB.reduce((a, d, j) => (peakDb >= d ? j : a), -1);
  return { lit, hold };
}
export const meterZone = j => (j < 10 ? 'ok' : j < 16 ? 'warn' : 'bad');

// ---- the display's digits: a string → for each character, the segments that light
export const digits = str => [...str].map(ch => SEG[ch] ?? '');

// ---- cues (phase 2): three per track, kept as timeline notes of kind `cue` with a `slot` (notes.js). `at` is the start cue,
// `to` the stop cue. Two computers may each have set a slot: the newest note of a slot is the one that counts.
export const CUE_KIND = 'cue', CUE_SLOTS = [1, 2, 3];
export function cueSlots(notes) {
  const out = { 1: null, 2: null, 3: null };
  for (const n of notes || []) if (n && n.kind === CUE_KIND && n.at != null && CUE_SLOTS.includes(n.slot) && (!out[n.slot] || (n.created || 0) > (out[n.slot].created || 0))) out[n.slot] = n;
  return out;
}
// a position moved past a point between two readings (loops, stop cues and reviews are checked on a timer)
export const crossed = (prev, pos, t) => prev < t && pos >= t;

// ---- auto cue (Studer, Technics): a new start cue moves to the first sound, a new stop cue to the end of the last sound.
// The track is read once into a peak per CD frame (1/75 s), so the cue lands on a frame, as the display counts.
export const AUTO_CUE_DB = [-60, -54, -48, -42, -36], DEFAULT_AUTO_CUE_DB = -48;
export function envelope(chans, rate) {
  const a = chans[0], b = chans[1] || a, per = rate / FPS, n = Math.ceil(a.length / per), env = new Float32Array(n);
  for (let k = 0; k < n; k++) { let pk = 0; for (let i = Math.floor(k * per), e = Math.min(a.length, Math.floor((k + 1) * per)); i < e; i++) { const x = Math.abs(a[i]), y = Math.abs(b[i]); if (x > pk) pk = x; if (y > pk) pk = y; } env[k] = pk; }
  return env;
}
// → seconds, or null when there is no sound that way. dir 1: from `from` onward, the start of the first frame at the level;
// dir -1: from `from` back, the end of the last frame at the level.
export function findSound(env, from, db, dir = 1) {
  const thr = 10 ** (db / 20), k0 = Math.max(0, Math.min(env.length, Math.floor(from * FPS + 1e-6)));
  if (dir > 0) { for (let k = k0; k < env.length; k++) if (env[k] >= thr) return k / FPS; return null; }
  for (let k = Math.min(env.length - 1, k0); k >= 0; k--) if (env[k] >= thr) return (k + 1) / FPS; return null;
}

// ---- review (Studer): start review plays the first seconds from the start cue, end review the last seconds before the stop
// cue (or the end of the track), 3 s more for each press; then the deck goes back to the start cue, paused.
export const REVIEW_START = 3, REVIEW_END = 7, REVIEW_MORE = 3;
export const reviewEndFrom = (stop, presses = 1, start = 0) => Math.max(start, stop - REVIEW_END - REVIEW_MORE * Math.max(0, presses - 1));

// ---- intro scan (Technics music scan, Studer intro mode): the first seconds of each track in turn.
export const INTRO_SECONDS = 10;
// → 'play' (keep playing), 'next' (go to `next`), or 'done' (the queue has been round once, or there is nothing next)
export function scanStep({ pos, next, first }) { if (pos < INTRO_SECONDS) return 'play'; return next == null || next === first ? 'done' : 'next'; }
