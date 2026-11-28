// Device playlists (owner, 2026-11-28: "dedicated playlists for 'devices' and also per device that sync by default").
// They are ordinary playlists in the notes store, with fixed ids so a rename keeps them: "All devices" goes on every
// paired device, "On <device>" on that one. Each is put into a device's sync selection the first time bootleg sees the
// device; after that the selection is the user's (removing one sticks). Adding music to one from the library or from
// the device's page is how a single artist, album or track gets onto a device.
export const ALL = { id: 'device:all', name: 'All devices' };
export const forDevice = d => ({ id: 'device:' + d.id, name: 'On ' + d.name });

/** `have` plus the keys of `add` it doesn't hold yet, in order; `added` counts them */
export function mergeKeys(have, add) {
  const seen = new Set(have), items = have.slice(); let added = 0;
  for (const k of add) if (k && !seen.has(k)) { seen.add(k); items.push(k); added++; }
  return { items, added };
}

/** Add track keys to a device playlist (made if missing). `store`: the notes store. Returns { added, playlist }. */
export async function addTo(store, target, keys) {
  const p = (await store.playlists()).find(x => x.id === target.id);
  const { items, added } = mergeKeys(p?.items || [], keys);
  const playlist = added || !p ? await store.savePlaylist({ id: target.id, name: p?.name || target.name, items }) : p;
  return { added, playlist };
}

/** Make sure a device playlist exists (empty is fine: sync skips empty playlists); returns its current name */
export async function ensure(store, target) {
  const p = (await store.playlists()).find(x => x.id === target.id);
  return p ? p.name : (await store.savePlaylist({ id: target.id, name: target.name, items: [] })).name;
}

/** A device was renamed: its own playlist follows; returns the names to swap in its selection, or null */
export async function rename(store, dev, newName) {
  const t = forDevice({ id: dev.id, name: newName }), p = (await store.playlists()).find(x => x.id === t.id);
  if (!p || p.name === t.name) return null;
  await store.savePlaylist({ ...p, name: t.name });
  return { from: p.name, to: t.name };
}

const norm = s => (s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/** Artists, albums and tracks in `tracks` matching `q` (every word somewhere in the field), best first, at most `max` each */
export function findMusic(tracks, q, max = 6) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return { artists: [], albums: [], tracks: [] };
  const hit = s => { const n = norm(s); return words.every(w => n.includes(w)); };
  const starts = s => norm(s).startsWith(words[0]);
  const artists = new Map(), albums = new Map(), found = [];
  for (const t of tracks) {
    const artist = t.albumArtist || t.artist || '';
    if (artist && hit(artist)) { if (!artists.has(artist)) artists.set(artist, { name: artist, tracks: [] }); artists.get(artist).tracks.push(t); }
    if (t.artist && t.artist !== artist && hit(t.artist)) { if (!artists.has(t.artist)) artists.set(t.artist, { name: t.artist, tracks: [] }); artists.get(t.artist).tracks.push(t); }
    if (t.album && (hit(t.album) || hit(artist + ' ' + t.album))) { const k = artist + '\u0000' + t.album; if (!albums.has(k)) albums.set(k, { name: t.album, artist, tracks: [] }); albums.get(k).tracks.push(t); }
    if (t.title && (hit(t.title) || hit((t.artist || '') + ' ' + t.title))) found.push(t);
  }
  const rank = (a, b, name) => (starts(name(b)) - starts(name(a))) || name(a).localeCompare(name(b));
  return {
    artists: [...artists.values()].sort((a, b) => rank(a, b, x => x.name)).slice(0, max),
    albums: [...albums.values()].sort((a, b) => rank(a, b, x => x.name)).slice(0, max),
    tracks: found.sort((a, b) => rank(a, b, x => x.title)).slice(0, max),
  };
}
