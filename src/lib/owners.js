// Who storage belongs to, and what to ask when it turns up somewhere else (device format revision 1.1, §5c, in
// bootleg-pod's contracts/device_format.md; link protocol `sync.owner`). Plain data in, plain data out: the Devices page
// (devices-ui.js) shows the question and sends the answer with the `device_owner` command.
//
// A medium (as `devices_list` / `link_media` return it) has `owner` ({player, name} or null), `players` (the records of
// bootleg-pods that used it), and over Wi-Fi `carrier` ({id, name}: the device it is in now), `role` (that device's role
// on it: owner, guest, unowned) and `rev11` (the device speaks revision 1.1).

/// A player's name: the paired device's name (`names`: id → name), else its record's (bootleg-pod writes only
/// "bootleg-pod" there, so that one doesn't count), else its model, else its id
export function playerName(rec, names = {}) {
  if (!rec) return '';
  return names[rec.id] || (rec.name && rec.name !== 'bootleg-pod' ? rec.name : '') || rec.model || rec.id;
}

/// Whose storage it is, for labels: its owner, else the player that used it last, else ''
export function ownerName(m, names = {}) {
  if (m.owner) return (m.owner.player && names[m.owner.player]) || m.owner.name || m.owner.player || '';
  const last = [...(m.players || [])].sort((a, b) => (b.last_seen || 0) - (a.last_seen || 0))[0];
  return playerName(last, names);
}

/// Whether storage is player `id`'s (shown with that device): its owner; without one, any player that used it
export function belongsTo(m, id) {
  if (m.owner) return m.owner.player === id;
  return (m.players || []).some(p => p.id === id);
}

/// The key a "Not now" or "carrying" answer is kept under: the same storage in the same device
export const placeKey = m => `${m.id}|${m.carrier?.id || ''}`;

/// What to ask about Wi-Fi storage in a device that isn't its owner, or null when there is nothing to ask:
/// `{ carrier, owner, previous: [{id, name}], choices: [{ kind, label, send }] }`. `send` is what `device_owner`
/// gets (`{player, name, drop}`); null means nothing changes on the device (the answer is only remembered here).
/// A choice with `askName` needs a name typed in first (a player that doesn't run bootleg).
/// `notNow`: keys answered "Not now" this session; `carrying`: medium id → carrier id answered "carrying" before.
export function placement(m, { names = {}, notNow = new Set(), carrying = {} } = {}) {
  if (!m.paired || !m.rev11 || !m.carrier || !m.id) return null;
  if (m.role !== 'guest' && m.role !== 'unowned') return null;
  if (notNow.has(placeKey(m))) return null;
  if (m.role === 'guest' && carrying[m.id] === m.carrier.id) return null;
  const carrier = { id: m.carrier.id, name: m.carrier.name || names[m.carrier.id] || m.carrier.id };
  // the other devices that used it, newest first: the one it came from leads
  const previous = [...(m.players || [])].filter(p => p.id !== carrier.id).sort((a, b) => (b.last_seen || 0) - (a.last_seen || 0)).map(p => ({ id: p.id, name: playerName(p, names) }));
  const choices = [{ kind: 'move', label: `Move it to ${carrier.name}`, send: { player: carrier.id, name: carrier.name, drop: previous.map(p => p.id) } }];
  if (m.owner) {
    const who = ownerName(m, names);
    choices.push({ kind: 'carry', label: `${carrier.name} is carrying it for ${who}`, send: null });
  } else {
    for (const p of previous) choices.push({ kind: 'carry', label: `${carrier.name} is carrying it for ${p.name}`, send: { player: p.id, name: p.name, drop: [] } });
    choices.push({ kind: 'carry', label: `${carrier.name} is carrying it for a player without bootleg…`, send: { player: null, name: '', drop: [] }, askName: true });
  }
  return { carrier, owner: m.owner || null, previous, choices };
}

/// The sentence above the choices
export function placementText(m, q) {
  if (q.owner) return `“${m.name}” belongs to ${q.owner.name}. It's in ${q.carrier.name} now.`;
  if (q.previous[0]) return `“${m.name}” was last in ${q.previous[0].name}. It's in ${q.carrier.name} now, and nothing says which device it belongs to.`;
  return `“${m.name}” is in ${q.carrier.name}, and nothing says which device it belongs to.`;
}

/// What a "bring in first" covers, for the line beside the choices: the storage's own outbox always; the previous
/// device's own plays (kept on that device as a guest) now if it is connected, else when it next connects
export function catchUpText(q, connected = () => false) {
  const prev = q.owner?.player ? [{ id: q.owner.player, name: q.owner.name }] : q.previous;
  if (!prev.length) return 'First bring in the plays, ratings and notes waiting on it';
  const who = prev.map(p => p.name).join(', ');
  const later = prev.filter(p => !connected(p.id)).map(p => p.name);
  return `First bring in the plays, ratings and notes made with it on ${who}` + (later.length ? ` (what ${later.join(', ')} kept on the device itself comes in when it next connects)` : '');
}
