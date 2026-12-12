// Headphone EQ profiles (bootleg-pod contracts/audio/headphone_eq.md; vendored as vendor/bootleg-headphones, built into
// dist/headphones.json): finding the model for an output's name, the filters of a profile as biquad coefficients, the lists
// chosen for a device, and the document sent to it. Pure functions, no DOM: tests/headphones.test.mjs runs the shared cases.

// ---- matching an output's name to a model (spec §3) ----
const NOISE = new Set(['headphones', 'headphone', 'headset', 'wireless', 'bluetooth', 'bt', 'usb', 'audio', 'stereo', 'hands-free', 'handsfree', 'a2dp', 'hfp']);
const fold = s => String(s || '').replace(/[’‘]/g, "'").replace(/[^\x00-\x7f]/g, '').toLowerCase();
const squash = s => s.replace(/[^a-z0-9]/g, '');
const stripBrackets = s => { let out = '', depth = 0; for (const c of s) { if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth = Math.max(0, depth - 1); else if (!depth) out += c; } return out; };
/** An output's name cleaned for matching: no owner, brackets or generic words; letters and digits only */
export function cleanDevice(name) {
  const toks = stripBrackets(fold(name)).split(/\s+/).filter(Boolean);
  if (toks.length > 1 && (toks[0].endsWith("'s") || toks[0].endsWith("s'"))) toks.shift();
  return squash(toks.filter(t => !NOISE.has(t.replace(/^[^a-z0-9-]+|[^a-z0-9-]+$/g, ''))).join(' '));
}
const splitModel = name => { const w = fold(name).split(/\s+/).filter(Boolean); return [squash(w[0] || ''), squash(w.slice(1).join(' '))]; };
/** How well a model's name fits an output's: 1 the same, below 1 a prefix of the model's, 0 no match */
export function score(device, model) {
  let d = cleanDevice(device); const [brand, rest] = splitModel(model);
  if (brand && d.startsWith(brand) && d.length > brand.length) d = d.slice(brand.length);
  if (d.length < 4 || !rest) return 0;
  return d === rest ? 1 : rest.startsWith(d) ? d.length / rest.length : 0;
}
/** `{ auto, suggest }`: `auto` the model when exactly one has the same name; `suggest` the near ones (0.6 and up), best first */
export function detect(device, models) {
  const sc = models.map((m, i) => [i, score(device, m.name)]).filter(([, s]) => s >= 0.6);
  const exact = sc.filter(([, s]) => s >= 1).map(([i]) => i);
  const auto = exact.length === 1 ? models[exact[0]] : null;
  const suggest = sc.filter(([i]) => !(auto && models[i] === auto)).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 5).map(([i]) => models[i]);
  return { auto, suggest };
}

// ---- finding and listing ----
/** The first word of a name; a number or one or two letters ("64 Audio", "1More") take the second too */
export function vendorOf(name) { const w = String(name).split(/\s+/).filter(Boolean), a = w[0] || ''; return (/^\d+$/.test(a) || a.length <= 2) && w[1] ? `${a} ${w[1]}` : a; }
const sq = s => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** Models whose name holds every word of the query, spaces and punctuation ignored ("wh1000" finds "WH-1000XM4") */
export function search(models, query) {
  const words = String(query || '').split(/\s+/).map(sq).filter(Boolean);
  return words.length ? models.filter(m => { const n = sq(m.name); return words.every(w => n.includes(w)); }) : [];
}
export const KINDS = { 'over-ear': 'Over-ear', 'in-ear': 'In-ear', earbud: 'Earbud' };

// ---- the filters (RBJ "Audio EQ Cookbook" biquads with Q: the same as EqualizerAPO, Peace and AutoEq) ----
/** `{ b, a }` normalized so a0 = 1, for an IIRFilterNode or any biquad; null for a type this reader doesn't know */
export function coeffs([type, fc, gain, q], rate) {
  const kind = { PK: 0, LSC: 1, HSC: 2 }[type]; if (kind === undefined) return null;
  const A = 10 ** (gain / 40), w = 2 * Math.PI * Math.min(fc / rate, 0.49), sn = Math.sin(w), cs = Math.cos(w), al = sn / (2 * Math.max(q, 0.05)), s = 2 * Math.sqrt(A) * al;
  const [b0, b1, b2, a0, a1, a2] = kind === 1 ? [A * ((A + 1) - (A - 1) * cs + s), 2 * A * ((A - 1) - (A + 1) * cs), A * ((A + 1) - (A - 1) * cs - s), (A + 1) + (A - 1) * cs + s, -2 * ((A - 1) + (A + 1) * cs), (A + 1) + (A - 1) * cs - s]
    : kind === 2 ? [A * ((A + 1) + (A - 1) * cs + s), -2 * A * ((A - 1) + (A + 1) * cs), A * ((A + 1) + (A - 1) * cs - s), (A + 1) - (A - 1) * cs + s, 2 * ((A - 1) - (A + 1) * cs), (A + 1) - (A - 1) * cs - s]
    : [1 + al * A, -2 * cs, 1 - al * A, 1 + al / A, -2 * cs, 1 - al / A];
  return { b: [b0 / a0, b1 / a0, b2 / a0], a: [1, a1 / a0, a2 / a0] };
}
/** |H| of one biquad at `f` Hz */
export function magnitude({ b, a }, f, rate) {
  const w = 2 * Math.PI * f / rate, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b[0] + b[1] * c1 + b[2] * c2, ni = -(b[1] * s1 + b[2] * s2), dr = 1 + a[1] * c1 + a[2] * c2, di = -(a[1] * s1 + a[2] * s2);
  return Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
}
/** The most a chain of filters raises anything, in dB (never below 0): the headroom a preamp must give back */
export function peakDb(filters, rate = 48000) {
  const cs = filters.map(f => coeffs(f, rate)).filter(Boolean); let peak = 1;
  for (let k = 0; k < 400; k++) { const f = 20 * 1000 ** (k / 399); peak = Math.max(peak, cs.reduce((p, c) => p * magnitude(c, f, rate), 1)); }
  return 20 * Math.log10(peak);
}
/** A model's variant to use: the chosen one, else the first (the best measured) */
export const variantOf = (model, i = 0) => model.variants[i] || model.variants[0];

// ---- what a device is sent ----
/** The model a person owns, as a selection entry: only the variant they chose, first */
const pick = (m, vi) => { const v = variantOf(m, vi | 0); return { id: m.id, name: m.name, kind: m.kind, variants: [v] }; };
/**
 * The document for a device (spec §1): `mode` 'all' (every model, its best variant), 'mine' (the models in `mine.ids`, the
 * variant chosen in `mine.variants`), or 'off' (null: nothing to send). `custom` are the person's own EQ profiles as models (§2a), sent with either.
 */
export function selectionDoc(catalog, mode, mine = { ids: [], variants: {} }, custom = []) {
  if (mode === 'off' || !catalog) return null;
  const doc = { format: 'bootleg-headphone-eq', version: 1, source: catalog.source };
  if (mode === 'all') return { ...doc, selection: 'all', models: [...catalog.models.map(m => pick(m, 0)), ...custom] };
  const ids = new Set(mine.ids || []);
  return { ...doc, selection: 'chosen', models: [...catalog.models.filter(m => ids.has(m.id)).map(m => pick(m, mine.variants?.[m.id])), ...custom] };
}
/** The size a selection takes on the wire, in bytes */
export const docBytes = doc => doc ? new TextEncoder().encode(JSON.stringify(doc)).length : 0;
/** What a profile does, in one line for people: its measurer and how many filters */
export const describe = (m, vi = 0) => { const v = variantOf(m, vi); return `${v.src}${v.rig ? ` (${v.rig})` : ''} · ${v.f.length} filters · preamp ${v.pre} dB`; };

let catalog = null;
/** The shipped catalog (dist/headphones.json, built from vendor/bootleg-headphones) */
export const loadCatalog = () => (catalog ||= fetch('/headphones.json').then(r => r.json()).then(j => (j.format === 'bootleg-headphone-eq' && j.version === 1 ? j : null)).catch(() => null).then(j => { if (!j) catalog = null; return j; }));      // a failed load is not kept: the next ask tries again
