// The Devices (tabs) page's data: one entry per thing you sync to, however it is reached. A device paired over the link
// (players-ui.js) with the storage it owns or carries, and storage on its own (an SD card or USB drive with no paired
// device) are both "players" here. Plain data in, plain data out; the page (devices-tabs.js) draws it.
import { belongsTo } from './owners.js';

/// the roles a device page can have, in tab order; capture and EQ profiles follow
export const TYPES = [
  { id: 'players', label: 'Players' },
  { id: 'outputs', label: 'Headphones & speakers' },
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
export function buildOutputs({ saved = [], system = '', cast = [], active = null } = {}) {
  const outputs = saved.map(o => o.via === 'cast'
    ? { ...o, connected: cast.some(c => castKey(c) === o.match), current: !!active && castKey(active) === o.match }
    : { ...o, connected: same(o.match, system), current: !active && same(o.match, system) });
  const detected = [];
  if (system && !saved.some(o => o.via !== 'cast' && same(o.match, system))) detected.push({ via: 'system', name: system, match: system });
  for (const c of cast) if (!saved.some(o => o.via === 'cast' && o.match === castKey(c))) detected.push({ via: 'cast', name: c.name, match: castKey(c) });
  return { outputs, detected };
}

/// a new output record; the id is made from the name and made unique among `taken`
export function makeOutput({ name, kind = 'headphones', via = 'system', match = '', playerKey = '' }, taken = []) {
  const base = 'o-' + (String(name || 'output').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'output');
  let id = base, n = 2; while (taken.includes(id)) id = base + '-' + n++;
  return { id, name: String(name || '').trim() || 'Output', kind: KINDS[kind] ? kind : 'other', via: via === 'cast' ? 'cast' : 'system', match: match || '', ...(playerKey ? { playerKey } : {}) };
}

/// the player a name probably belongs to (a card called "JBL Flip" and an output called "JBL Flip 6"): offered, never done on its own
export function likelyPlayer(name, players) {
  const n = String(name || '').trim().toLowerCase(); if (n.length < 3) return null;
  return players.find(p => { const q = String(p.name || '').trim().toLowerCase(); return q.length >= 3 && (q.includes(n) || n.includes(q)); }) || null;
}
