// The audio side of EQ profiles: ten filters and a preamp, and the headphone correction ahead of them, inserted in the player's
// bus (player.insert) only while a profile applies; with none, nothing is inserted. The same chain as extensions/equalizer.
import { BANDS, Q, clean, hpGainDb } from './eq.js';
import { coeffs } from './headphones.js';

export function createEqEngine({ player }) {
  let stage = null, hpKey = '';
  function ensure() {
    if (stage) return stage;
    const ctx = player.ctx, pre = ctx.createGain(), hpIn = ctx.createGain();
    const filters = BANDS.map((f, i) => { const b = ctx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === BANDS.length - 1 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = Q; return b; });
    filters.reduce((a, b) => (a.connect(b), b), pre); hpIn.connect(pre);
    stage = { ctx, pre, hpIn, filters, iir: [], remove: player.insert(hpIn, filters[filters.length - 1]) }; hpKey = '';
    return stage;
  }
  function drop() {
    if (!stage) return;
    stage.remove(); for (const n of [stage.hpIn, stage.pre, ...stage.iir, ...stage.filters]) { try { n.disconnect(); } catch { /* already apart */ } }
    stage = null; hpKey = '';
  }
  /** Applies a profile (or none: takes the stage out). Safe to call on every slider move. */
  function set(profile) {
    if (!profile) { drop(); return; }
    const s = ensure(), p = clean(profile), now = s.ctx.currentTime;
    s.pre.gain.setTargetAtTime(10 ** (p.preamp / 20), now, 0.01); p.gains.forEach((g, i) => s.filters[i].gain.setTargetAtTime(g, now, 0.01));
    const key = p.hp ? p.hp.id + '|' + p.hp.src + '|' + p.hp.f.length : '';
    if (key !== hpKey) {
      hpKey = key; s.hpIn.disconnect(); s.iir.forEach(n => { try { n.disconnect(); } catch { /* gone */ } });
      s.iir = p.hp ? p.hp.f.map(f => coeffs(f, s.ctx.sampleRate)).filter(Boolean).map(c => s.ctx.createIIRFilter(c.b, c.a)) : [];
      [s.hpIn, ...s.iir, s.pre].reduce((a, b) => (a.connect(b), b));
    }
    s.hpIn.gain.value = p.hp ? 10 ** (hpGainDb(p.hp, s.ctx.sampleRate) / 20) : 1;
  }
  return { set, stop: drop, get active() { return !!stage; } };
}
