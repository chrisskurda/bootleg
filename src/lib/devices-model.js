// The Devices (tabs) page's data: one entry per thing you sync to, however it is reached. A device paired over the link
// (players-ui.js) with the storage it owns or carries, and storage on its own (an SD card or USB drive with no paired
// device) are both "players" here. Plain data in, plain data out; the page (devices-tabs.js) draws it.
import { belongsTo } from './owners.js';

/// the tabs, in order; capture follows
export const TYPES = [
  { id: 'players', label: 'Players' },
  { id: 'outputs', label: 'Headphones & speakers' },
  { id: 'eq', label: 'EQ profiles' },
  { id: 'capture', label: 'Capture' },
];
export const KINDS = { headphones: 'Headphones', earbuds: 'Earbuds', speaker: 'Speaker', other: 'Other' };

/**
 * @param {{paired: object[], found: object[], media: object[], known: object, hidden: (m: object) => boolean, showImages: boolean}} x
 *   paired: devices paired over the link ({id, name}); found: devices seen on the network or a cable now ({id, name, addrs});
 *   media: storage as the app lists it ({paired, id, name, label, volume, total, free, bytes, owner, players}); known: storage seen before, by id
 * @returns {{players: object[], loose: object[], nearby: object[], away: object[]}}
 */
export function buildPlayers({ paired = [], found = [], media = [], known = {}, hidden = () => false, showImages = false }) {
  const shown = media.filter(m => !hidden(m));
  const mine = shown.filter(m => m.paired), taken = new Set();
  const players = paired.map(p => {
    const storage = mine.filter(m => !taken.has(m) && belongsTo(m, p.id));
    storage.forEach(m => taken.add(m));
    const on = found.find(f => f.id === p.id);
    return entry({ key: 'link:' + p.id, id: p.id, name: p.name, linked: p, online: !!on, usb: !!on?.addrs?.[0]?.startsWith('usb:'), storage });
  });
  for (const m of mine) if (!taken.has(m)) players.push(entry({ key: 'vol:' + (m.id || m.volume), id: m.id, name: m.name || m.label, linked: null, online: true, usb: false, storage: [m] }));
  const loose = shown.filter(m => !m.paired && (m.volume_kind !== 'image' || showImages));
  const nearby = found.filter(f => !paired.some(p => p.id === f.id));
  const present = new Set(mine.map(m => m.id));
  const away = Object.values(known).filter(k => !present.has(k.id) && !paired.some(p => p.id === k.id));
  return { players, loose, nearby, away };
}

function entry(e) {
  const total = e.storage.reduce((n, m) => n + (m.total || 0), 0), free = e.storage.reduce((n, m) => n + (m.free ?? 0), 0);
  const ours = e.storage.reduce((n, m) => n + (m.bytes || 0), 0);
  const pending = e.storage.reduce((n, m) => n + (m.outbox || 0), 0);
  const seen = Math.max(0, ...e.storage.flatMap(m => (m.players || []).map(p => p.last_seen || 0)));
  return { ...e, total, free, ours, pending, lastSeen: seen || null, error: e.storage.find(m => m.error)?.error || '' };
}

/// A storage bar's pieces as percentages of its total: what is not ours, and what bootleg put there
export function spaceParts({ total, free, ours }) {
  if (!total) return null;
  const used = total - (free ?? 0);
  return { other: Math.max(0, (used - ours) / total * 100), ours: Math.min(100, ours / total * 100) };
}

/// The state a card shows: a dot class and a word
export function statusOf(p) {
  if (p.error) return { dot: 'bad', text: 'Needs attention' };
  if (p.linked) return p.online ? { dot: 'ok', text: p.usb ? 'On a cable' : 'On the network' } : { dot: 'off', text: 'Not on the network' };
  return p.storage.length ? { dot: 'ok', text: 'Connected' } : { dot: 'off', text: 'Not connected' };
}

// ---- headphones & speakers: what you listen on --------------------------------------------------------------------
// An output is something audio goes to: this computer's current output (a Bluetooth or USB device, its speakers; matched by the
// name the system gives it) or a cast target (DLNA …). The person names the ones they use and picks a kind; `playerKey` is the
// crossover: the same thing is also a player (a speaker with a card slot), so it has one page, not two.
const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
export const castKey = d => d.plugin + ':' + d.id;

/**
 * @param {{saved: object[], system: string, cast: object[], active: object|null}} x
 *   saved: [{id, name, kind, via: 'system'|'cast', match, playerKey?}]; system: the name of the output in use ('' if unknown);
 *   cast: cast targets found now ({plugin, id, name}); active: the cast target in use, or null
 * @returns {{outputs: object[], detected: object[]}} outputs: saved ones with `connected` and `current`; detected: not saved yet
 */
export function buildOutputs({ saved = [], system = '', cast = [], active = null, fits = null } = {}) {
  // `fits(output, system)`: a headphone profile's output also matches the system's name when headphones.js says it is that model
  const at = o => same(o.match, system) || (!!o.hp && !!system && !!fits?.(o, system));
  const outputs = saved.map(o => o.via === 'cast'
    ? { ...o, connected: cast.some(c => castKey(c) === o.match), current: !!active && castKey(active) === o.match }
    : { ...o, connected: at(o), current: !active && at(o) });
  const detected = [];
  if (system && !saved.some(o => o.via !== 'cast' && same(o.match, system))) detected.push({ via: 'system', name: system, match: system });
  for (const c of cast) if (!saved.some(o => o.via === 'cast' && o.match === castKey(c))) detected.push({ via: 'cast', name: c.name, match: castKey(c) });
  return { outputs, detected };
}

/// a new output record; the id is made from the name and made unique among `taken`
export function makeOutput({ name, kind = 'headphones', via = 'system', match = '', playerKey = '', hp = null }, taken = []) {
  const base = 'o-' + (String(name || 'output').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'output');
  let id = base, n = 2; while (taken.includes(id)) id = base + '-' + n++;
  return { id, name: String(name || '').trim() || 'Output', kind: KINDS[kind] ? kind : 'other', via: via === 'cast' ? 'cast' : 'system', match: match || '', ...(playerKey ? { playerKey } : {}), ...(hp ? { hp } : {}) };
}

// ---- headphone profiles as devices ---------------------------------------------------------------------------------
// A profile you chose in "My headphones" (headphones.js: an AutoEq model and the measurement picked) can be made a device: an
// output that carries the model's id and a snapshot of its specs, so the page can still show them with nothing connected
// (and with the catalog not loaded). The output is the device; the profile is what it knows about itself.
const HP_KIND = { 'over-ear': 'headphones', 'in-ear': 'earbuds', earbud: 'earbuds' };
/// a catalog model's specs for a device page: what the measurement is, how many filters, the preamp it asks for
export function specOf(model, variant = 0) {
  const v = model.variants[variant] || model.variants[0] || { f: [], pre: 0 };
  return { id: model.id, variant: model.variants[variant] ? variant : 0, name: model.name, form: model.kind, src: v.src || '', rig: v.rig || '', filters: v.f.length, pre: v.pre ?? 0, variants: model.variants.length };
}
/// an output record for a profile: named for the model, matched by its name, kind from its form
export function outputFromProfile(model, variant = 0, taken = []) {
  return makeOutput({ name: model.name, kind: HP_KIND[model.kind] || 'headphones', via: 'system', match: model.name, hp: specOf(model, variant) }, taken);
}
/// the chosen models (`ids`) that are not yet a device
export const profilesToOffer = (ids = [], saved = []) => ids.filter(id => !saved.some(o => o.hp?.id === id));
/// which players carry a profile: `modeOf(storage)` is 'off' | 'mine' | 'all' (headphones-ui.js); [{ player, mode }]
export function syncedTo(hpId, players, mine, modeOf) {
  const out = [];
  for (const p of players) {
    const modes = p.storage.map(modeOf), mode = modes.includes('all') ? 'all' : modes.includes('mine') ? 'mine' : 'off';
    if (mode === 'all' || (mode === 'mine' && mine.includes(hpId))) out.push({ player: p.name, key: p.key, mode });
  }
  return out;
}

// ---- recording, ripping and live shows: what a capture device made -------------------------------------------------
// Notes keep a provenance for every recording the Record and CD plugins and the Shows importer make (`kind`, `device`, `date`).
// The Capture tab reads them back so a device page shows what came from it. `records` are the notes' track records.
export const CAPTURE_KINDS = { 'cd-rip': 'CD rips', 'vinyl-rip': 'Records', 'live-recording': 'Live recordings' };
export function capturedBy(records = []) {
  const made = records.filter(r => r.provenance && CAPTURE_KINDS[r.provenance.kind]);
  const counts = {}; for (const r of made) counts[r.provenance.kind] = (counts[r.provenance.kind] || 0) + 1;
  const recent = made.slice().sort((a, b) => String(b.provenance.date || '').localeCompare(String(a.provenance.date || ''))).slice(0, 6);
  return { total: made.length, counts, recent };
}
/// the recordings a named device made: the provenance's `device` holds a part of its name, either way round
export const fromDevice = (records = [], name = '') => {
  const n = String(name).trim().toLowerCase();
  return n.length < 3 ? [] : records.filter(r => { const d = String(r.provenance?.device || '').trim().toLowerCase(); return d.length >= 3 && (d.includes(n) || n.includes(d)); });
};

/// the player a name probably belongs to (a card called "JBL Flip" and an output called "JBL Flip 6"): offered, never done on its own
export function likelyPlayer(name, players) {
  const n = String(name || '').trim().toLowerCase(); if (n.length < 3) return null;
  return players.find(p => { const q = String(p.name || '').trim().toLowerCase(); return q.length >= 3 && (q.includes(n) || n.includes(q)); }) || null;
}
