// Resume position: remembering the place in long recordings (mixes, shows, audiobooks) and picking it up again, here or on
// a player. The rule is written in bootleg-pod's device format (§6, "Resume position"); bootleg-pod implements it in Rust and
// both pass the cases in vendor/bootleg-listening/resume_cases.json.

/** Only a recording this long (seconds) has a place kept: a song is started over. */
export const MIN_LENGTH = 600;
/** Before this (seconds) nothing is kept: you have only just begun, or went back to the start. */
export const MIN_AT = 30;
/** Within this of the end (seconds) the recording counts as finished and its place is cleared. */
export const END_LEEWAY = 60;
/** While playing, the place is written at most this often (ms). */
export const SAVE_EVERY_MS = 15000;

/** The place to keep when leaving a recording at `pos` of `dur` seconds: whole seconds, or 0 to clear (nothing to keep). */
export function resumePoint(pos, dur) {
  if (!(dur >= MIN_LENGTH) || !(pos >= MIN_AT) || pos > dur - END_LEEWAY) return 0;
  return Math.floor(pos);
}
/** Where to start a recording of `dur` seconds (unknown: 0) that has the kept place `kept` (a record's `resume`): seconds, or 0 for the top. */
export function startAt(kept, dur) {
  const at = Math.floor(+kept?.at || 0);
  return at >= MIN_AT && (!(dur > 0) || (dur >= MIN_LENGTH && at <= dur - END_LEEWAY)) ? at : 0;
}
/** Of two kept places, the newer one (a clear is a place too: `at` 0, so an older place doesn't come back). */
export const newerResume = (a, b) => (!a ? b || null : !b ? a : (b.ts || 0) > (a.ts || 0) ? b : a);

/** Watches the player: writes the place of a long recording while it plays and when it is left, and starts one where it was left. */
export class ResumeKeeper {
  constructor({ player, store, keyOf, deviceId, now = () => Date.now(), onStart = () => {}, onError = () => {} }) {
    Object.assign(this, { player, store, keyOf, deviceId, now, onStart, onError, cur: null, savedAt: 0, _chain: Promise.resolve() });
  }
  tick() {
    const p = this.player, item = p.video ? null : p.item, dur = item ? p.dur() || item.duration || 0 : 0;
    if (this.cur && this.cur.item !== item) this._leave();
    if (!item) return;
    if (!this.cur) { this.cur = { item, key: this.keyOf(item), pos: p.pos(), dur, started: false, dirty: false }; this._begin(this.cur); }
    const c = this.cur; if (dur > 0) c.dur = dur;
    if (!c.started) return;
    const moved = Math.abs(p.pos() - c.pos) > 1;
    c.pos = p.pos();
    if (p.playing && moved) c.dirty = true;
    if (c.dirty && p.playing && this.now() - this.savedAt >= SAVE_EVERY_MS) this._write(c);
    else if (c.dirty && !p.playing) this._write(c);
  }
  async _begin(c) {
    try {
      const rec = await this.store.get(c.key);
      if (this.cur !== c) return;
      // the duration of a stream or a stem set may arrive after the track starts: wait a moment for it
      for (let i = 0; i < 20 && !(c.dur > 0) && this.cur === c; i++) await new Promise(r => setTimeout(r, 250));
      const at = startAt(rec.resume, c.dur);
      if (at && this.cur === c && this.player.pos() < MIN_AT) { this.player.seek(at); c.pos = at; this.onStart(c.item, at); }
    } catch (e) { this.onError(e); }
    if (this.cur === c) { c.started = true; c.pos = this.player.pos(); }
  }
  _leave() { const c = this.cur; this.cur = null; if (c?.started && c.dirty) this._write(c); }
  /** Writes the place now (the window is closing). */
  close() { if (this.cur?.started && this.cur.dirty) this._write(this.cur); return this._chain; }
  _write(c) {
    c.dirty = false; this.savedAt = this.now();
    const at = resumePoint(c.pos, c.dur), ts = this.now();
    this._chain = this._chain.then(async () => {
      const held = await this.store.get(c.key);
      if (!at && !(held.resume?.at > 0)) return;      // nothing kept, nothing to clear
      await this.store.setResume(c.key, { at, dur: Math.round(c.dur), ts, player: await this.deviceId() });
    }).catch(this.onError);
  }
}

export function startResume({ player, store, keyOf, deviceId, onStart, onError }) {
  const keeper = new ResumeKeeper({ player, store, keyOf, deviceId, onStart, onError });
  const timer = setInterval(() => keeper.tick(), 1000);
  player.addEventListener('change', () => keeper.tick());
  globalThis.addEventListener?.('pagehide', () => keeper.close());
  return { keeper, stop() { clearInterval(timer); } };
}
