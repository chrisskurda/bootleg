// EQ profiles: a named bundle of ten band gains, a preamp, and (optionally) the AutoEq correction for some headphones. The
// profile is what you edit and what an output points at (Devices → Headphones & speakers). Plain data in, plain data out; the
// audio side is eq-engine.js. This is the Equalizer extension's idea (extensions/equalizer) with a library of profiles.
import { coeffs, magnitude, peakDb } from './headphones.js';

export const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const Q = 1.1;
export const GAIN = { min: -12, max: 12 }, PREAMP = { min: -12, max: 6 };
export const PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Loudness: [5, 4, 1, 0, -1, 0, 0, 1, 3, 4],
  Night: [-4, -3, -1, 0, 0, 1, 1, 0, -2, -4],
};
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? Math.round(+v * 2) / 2 : 0));

/// the profiles that ship: the presets, which can be used and copied but not changed
export const builtins = () => Object.entries(PRESETS).map(([name, gains]) => ({ id: 'builtin:' + slug(name), name, preamp: 0, gains: [...gains], hp: null, builtin: true }));

/// a profile as the rest of the code may rely on it: ten gains in range, a preamp in range, a name, an AutoEq snapshot or null
export function clean(p = {}) {
  const gains = BANDS.map((_, i) => num(p.gains?.[i], GAIN.min, GAIN.max)), hp = p.hp && Array.isArray(p.hp.f) && p.hp.f.length ? { id: String(p.hp.id || ''), name: String(p.hp.name || ''), src: String(p.hp.src || ''), pre: Math.min(0, +p.hp.pre || 0), f: p.hp.f } : null;
  return { id: String(p.id || ''), name: String(p.name || '').trim() || 'Untitled', preamp: num(p.preamp, PREAMP.min, PREAMP.max), gains, hp, ...(p.builtin ? { builtin: true } : {}) };
}
export function makeProfile(p, taken = []) {
  const c = clean(p), base = 'p-' + (slug(c.name) || 'profile'); let id = base, n = 2; while (taken.includes(id)) id = base + '-' + n++;
  return { ...c, id, builtin: undefined };
}
/// whether what you edit differs (the id and the built-in mark don't count)
export const differs = (a, b) => { const x = clean(a), y = clean(b); return x.name !== y.name || x.preamp !== y.preamp || x.gains.join() !== y.gains.join() || (x.hp?.id || '') !== (y.hp?.id || '') || (x.hp?.src || '') !== (y.hp?.src || ''); };

/// the ten bands as filters ([type, Hz, dB, Q]) the same way headphones.js reads them: shelves at the ends, peaking between
export const bandFilters = gains => BANDS.map((f, i) => [i === 0 ? 'LSC' : i === BANDS.length - 1 ? 'HSC' : 'PK', f, gains[i] || 0, Q]);
/// what the headphone correction does to the level: its own preamp, or more if the filters would raise anything past it
export const hpGainDb = (hp, rate = 48000) => hp ? Math.min(Math.min(hp.pre, 0), -peakDb(hp.f, rate)) : 0;

/// the response in dB at `n` points from 20 Hz to 20 kHz: the correction, the bands and the preamp together
export function curveDb(profile, rate = 48000, n = 120) {
  const p = clean(profile), cs = [...(p.hp ? p.hp.f : []), ...bandFilters(p.gains)].map(f => coeffs(f, rate)).filter(Boolean), off = p.preamp + hpGainDb(p.hp, rate);
  return Array.from({ length: n }, (_, i) => { const f = 20 * 1000 ** (i / (n - 1)); return 20 * Math.log10(cs.reduce((m, c) => m * magnitude(c, f, rate), 1)) + off; });
}

// ---- which profile an output uses ----
// An output (devices-model.js) may carry `eq`: a profile id, 'off' (no EQ for it), or nothing (the default profile).
const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
/// the profile id for the output in use, by its name; null means no EQ
export function profileFor(name, outputs, defaultId = '', fits = null) {
  // an output is the one in use when its name is the system's, or (a headphone device) when `fits` says the system's name is one of its models
  const o = outputs.find(x => x.via !== 'cast' && (same(x.match, name) || (!!x.hp && !!name && !!fits?.(x, name))));
  const id = !o || !o.eq ? defaultId : o.eq === 'off' ? '' : o.eq;
  return id || null;
}
/// an EQ preset made of a headphone model's AutoEq correction, as the model's `variant` measures it
export const presetFromModel = (m, variant = 0) => { const v = m.variants[variant] || m.variants[0]; return { name: m.name, gains: [], hp: { id: m.id, name: m.name, src: v.src, pre: v.pre, f: v.f } }; };
/// A profile as a custom model of the headphone EQ format (§2a), to send to a player: its band filters that are not flat, after
/// any AutoEq filters, and one preamp (the profile's and the AutoEq one, never above 0). null for a profile that does nothing
/// (flat bands, no correction) or one that is only an AutoEq model (the player has that model already).
export function customModel(p) {
  const c = clean(p); if (c.builtin) return null;
  const bands = bandFilters(c.gains).filter(f => f[2] !== 0);
  if (!bands.length) return null;
  return { id: 'custom-' + (slug(c.id.replace(/^p-/, '')) || 'profile'), name: c.name, kind: 'custom', custom: true, variants: [{ src: 'bootleg', rig: '', pre: Math.min(0, c.preamp + (c.hp?.pre || 0)), f: [...(c.hp?.f || []), ...bands] }] };
}
export const customModels = profiles => profiles.map(customModel).filter(Boolean);
/// the outputs that use a profile (by name), for its "Applied to" line
export const usedBy = (id, outputs) => outputs.filter(o => o.eq === id);

// ---- the library of profiles, kept in the app's store ----
export function eqStore(store) {
  const user = () => store.get('eq.profiles', []).map(p => ({ ...clean(p), id: p.id }));
  const api = {
    all: () => [...builtins(), ...user()],
    get: id => api.all().find(p => p.id === id) || null,
    save(p) { const list = user(), c = { ...clean(p), id: p.id }, at = list.findIndex(x => x.id === c.id); if (at >= 0) list[at] = c; else list.push(c); store.set('eq.profiles', list); return c; },
    create(p) { const c = makeProfile(p, api.all().map(x => x.id)); store.set('eq.profiles', [...user(), c]); return c; },
    remove(id) { store.set('eq.profiles', user().filter(p => p.id !== id)); if (api.defaultId() === id) api.setDefault(''); },
    defaultId: () => store.get('eq.default', ''),
    setDefault: id => store.set('eq.default', id || ''),
    on: () => !!store.get('eq.on', true),      // always on unless someone turned it off before this was the way it works
    setOn: v => store.set('eq.on', !!v),
    migrated: () => !!store.get('eq.migrated', false),
  };
  return api;
}

/**
 * The Equalizer extension's one curve and its remembered headphones, as profiles: "My EQ" (its bands, preamp and headphone
 * correction, as the default) and one profile per headphone it remembered for an output name, with the output name returned
 * so the caller can point the matching output at it.
 * @param {{gains?: number[], preamp?: number, on?: boolean, hp?: object|null, hpBind?: object}} ext   the extension's own settings
 * @param {object[]} models   the AutoEq catalog's models (to turn a remembered id into filters)
 * @returns {{profiles: object[], binds: {name: string, profile: string}[], defaultId: string}}
 */
export function fromExtension(ext = {}, models = []) {
  const profiles = [], taken = [], binds = []; let defaultId = '';
  const touched = (ext.gains || []).some(g => g) || +ext.preamp || ext.hp;
  if (touched) { const p = makeProfile({ name: 'My EQ', preamp: ext.preamp, gains: ext.gains, hp: ext.hp }, taken); profiles.push(p); taken.push(p.id); if (ext.on !== false) defaultId = p.id; }
  const byModel = new Map();
  for (const [name, id] of Object.entries(ext.hpBind || {})) {
    const m = id && models.find(x => x.id === id); if (!m) continue;
    if (!byModel.has(m.id)) { const v = m.variants[0], p = makeProfile({ name: m.name, gains: [], hp: { id: m.id, name: m.name, src: v.src, pre: v.pre, f: v.f } }, taken); profiles.push(p); taken.push(p.id); byModel.set(m.id, p.id); }
    binds.push({ name, profile: byModel.get(m.id) });
  }
  return { profiles, binds, defaultId };
}
