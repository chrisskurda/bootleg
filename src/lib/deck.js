// The CD deck (docs/plugins/DECKS.md): a front panel over the player, modeled on broadcast CD players. These are its pure
// parts, tested without a page (tests/deck.test.mjs): time code to the frame, what the display shows, the keypad, the track
// grid, the varispeed ranges and the level meter. deck-ui.js draws them.

export const FPS = 75;                                   // a CD's frames per second: the display counts to the frame
export const SEGMENTS = 'abcdefg';
export const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '' };
export const TIME_MODES = ['elapsed', 'remain', 'total'];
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

// What the time display shows. `mode`: elapsed | remain (to the end of this track) | total (to the end of the queue).
// `disc` counts across the queue, the way a CD player's disc time counts across the disc.
export function shownTime({ pos = 0, dur = 0, mode = 'elapsed', disc = false, before = 0, total = 0 }) {
  if (mode === 'total') return { secs: Math.max(0, total - before - pos), minus: true };
  if (mode === 'remain') return { secs: Math.max(0, disc ? total - before - pos : dur - pos), minus: true };
  return { secs: disc ? before + pos : pos, minus: false };
}
// The end-of-music warning: the time flashes for the last 15 seconds of a track (Studer: 15 s before the pause).
export const EOM_SECONDS = 15;
export const eom = ({ pos, dur, playing }) => !!playing && dur > 0 && dur - pos <= EOM_SECONDS;

// Queue durations → the time before the current track and the whole queue (unknown lengths count as 0).
export function queueTimes(queue, index) {
  let before = 0, total = 0; queue.forEach((t, i) => { const d = +(t && t.duration) || 0; total += d; if (i < index) before += d; }); return { before, total };
}

// ---- the keypad: a track number, then minutes, seconds and frames (*Time* moves to the next field), *Enter* goes there.
export const FIELDS = ['track', 'min', 'sec', 'frame'];
export const entryStart = () => ({ f: 0, v: ['', '', '', ''] });
export function entryDigit(e, d) { e = e ? { f: e.f, v: e.v.slice() } : entryStart(); e.v[e.f] = (e.v[e.f] + d).slice(e.f ? -2 : -3); return e; }
export function entryNext(e) { e = e ? { f: e.f, v: e.v.slice() } : { f: 0, v: ['', '', '', ''] }; e.f = (e.f + 1) % FIELDS.length; return e; }
// → { index, at } or { error }. `count` tracks in the queue; `durOf(i)` a track's length if known (0 = unknown, allowed).
export function entryTarget(e, { index, count, durOf = () => 0 }) {
  if (!e) return { error: 'nothing entered' };
  const n = e.v[0] === '' ? index + 1 : +e.v[0];
  if (!count) return { error: 'nothing in the queue' };
  if (n < 1 || n > count) return { error: `there is no track ${n}` };
  const mm = +e.v[1] || 0, ss = +e.v[2] || 0, ff = +e.v[3] || 0;
  if (ss > 59) return { error: 'seconds go up to 59' };
  if (ff >= FPS) return { error: `frames go up to ${FPS - 1}` };
  const at = mm * 60 + ss + ff / FPS, d = durOf(n - 1);
  if (d && at >= d) return { error: `track ${n} is only ${timecode(d).slice(0, 2).join(':')} long` };
  return { index: n - 1, at };
}

// ---- the track grid: 20 cells, the page of the queue the current track is on
export function grid(index, count, size = 20) {
  const page = Math.max(0, Math.floor(Math.max(0, index) / size)) * size;
  return Array.from({ length: size }, (_, k) => { const i = page + k; return { n: i + 1, has: i < count, current: i === index, played: i < index }; });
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
