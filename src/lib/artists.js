// Artists for the Artists page (artists-ui.js): the library's tracks grouped by who made the record. An artist's own
// tracks are those whose album artist (or, without one, artist) is them, grouped into albums; tracks they play on
// someone else's album (a compilation, a guest spot) are listed apart as "appears on". Names are compared without case
// and surrounding spaces; the spelling shown is the first one met. Sorted the way a record shop files them: a leading
// "The", "A" or "An" is ignored, and tracks without an artist come last.

const ARTICLE = /^(the|a|an)\s+/i;
export const UNKNOWN = 'Unknown artist';
export const artistKey = name => (name || '').trim().toLowerCase();
export const filingName = name => (name || '').trim().replace(ARTICLE, '');

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/// `tracks` in library order → `[{ key, name, albums: [{ key, album, artist, coverUrl, tracks }], tracks, appears }]`
export function artistsOf(tracks) {
  const m = new Map();
  const get = name => {
    const k = artistKey(name);
    if (!m.has(k)) m.set(k, { key: k, name: (name || '').trim() || UNKNOWN, albums: new Map(), tracks: [], appears: [] });
    return m.get(k);
  };
  for (const t of tracks) {
    if (t.kind && t.kind !== 'track') continue;                       // stem sets have their own page
    const a = get(t.albumArtist || t.artist);
    a.tracks.push(t);
    const ak = t.album || '';
    if (!a.albums.has(ak)) a.albums.set(ak, { key: `${a.key}\u0000${ak}`, album: t.album || '', artist: a.name, coverUrl: t.coverUrl, tracks: [] });
    const al = a.albums.get(ak); al.tracks.push(t); al.coverUrl ||= t.coverUrl;
    if (t.artist && t.albumArtist && artistKey(t.artist) !== artistKey(t.albumArtist)) get(t.artist).appears.push(t);
  }
  return [...m.values()]
    .map(a => ({ ...a, albums: [...a.albums.values()].sort((x, y) => (!x.album) - (!y.album)) }))      // loose tracks after the albums
    .sort((x, y) => (!x.key) - (!y.key) || collator.compare(filingName(x.name), filingName(y.name)));
}

/// The search box: an artist matches by name
export const matchesArtist = (a, q) => !q || a.name.toLowerCase().includes(q.trim().toLowerCase());
