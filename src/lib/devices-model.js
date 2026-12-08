// The Devices (tabs) page's data: one entry per thing you sync to, however it is reached. A device paired over the link
// (players-ui.js) with the storage it owns or carries, and storage on its own (an SD card or USB drive with no paired
// device) are both "players" here. Plain data in, plain data out; the page (devices-tabs.js) draws it.
import { belongsTo } from './owners.js';

/// the roles a device page can have, in tab order; only `players` is built so far
export const TYPES = [
  { id: 'players', label: 'Players' },
];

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
