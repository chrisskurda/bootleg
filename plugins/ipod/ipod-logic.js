// iPod plugin logic without the page (docs/plugins/IPOD.md): which iPod tracks the library already has, and what each
// imported track brings along — its rating, its play counts (collected per source, docs/PLAN.md "Roadmap: play
// counts") and where it came from.

/** Lengths closer than this count as the same recording. */
export const SAME_LENGTH_TOLERANCE_SECONDS = 2;
/** The tag every imported track gets, so the import can be found again. */
export const IMPORT_TAG = 'imported:ipod';
const STARS_PER_RATING_POINT = 1 / 20;
const MS_PER_SECOND = 1000;

const fold = text => (text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const matchKey = (artist, album, title) => `${fold(artist)}\u0000${fold(album)}\u0000${fold(title)}`;

/**
 * The ids of iPod tracks the library already has: same artist, album and title (ignoring case and accents), and a
 * length within two seconds when both lengths are known.
 */
export function alreadyInLibrary(ipodTracks, libraryTracks) {
  const lengths = new Map();
  for (const track of libraryTracks || []) {
    if (track.kind && track.kind !== 'track') continue;
    const key = matchKey(track.artist, track.album, track.title);
    if (!lengths.has(key)) lengths.set(key, []);
    lengths.get(key).push(Number.isFinite(track.duration) ? track.duration : null);
  }
  const found = new Set();
  for (const track of ipodTracks || []) {
    const candidates = lengths.get(matchKey(track.artist, track.album, track.title));
    if (!candidates) continue;
    const seconds = track.lengthMs ? track.lengthMs / MS_PER_SECOND : null;
    const sameLength = length => length == null || seconds == null || Math.abs(length - seconds) <= SAME_LENGTH_TOLERANCE_SECONDS;
    if (candidates.some(sameLength)) found.add(track.id);
  }
  return found;
}

/**
 * The iPod keeps times as wall-clock readings in the zone of the computer that last synced it, not as instants. This
 * reads one (seconds since 1970, as if UTC) in this computer's time zone, which is the best guess there is.
 */
export function wallClockToMs(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const clock = new Date(seconds * MS_PER_SECOND);
  return new Date(clock.getUTCFullYear(), clock.getUTCMonth(), clock.getUTCDate(), clock.getUTCHours(), clock.getUTCMinutes(), clock.getUTCSeconds()).getTime();
}

const isoDay = ms => {
  if (ms == null) return '';
  const day = new Date(ms);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};

/** The source play counts are filed under: one per iPod database, so importing the same iPod twice counts once. */
export const sourceId = scan => `ipod:${scan.database.id}`;

/** What the library is told about one imported track. `context`: { source, label, model, importedAt, timeZone }. */
export function annotationsFor(track, context) {
  const added = wallClockToMs(track.dateAdded);
  return {
    tags: [IMPORT_TAG],
    rating: track.rating ? track.rating * STARS_PER_RATING_POINT : 0,
    plays: {
      source: context.source,
      label: context.label,
      count: track.playCount || 0,
      skips: track.skipCount || 0,
      lastPlayed: wallClockToMs(track.lastPlayed),
      lastSkipped: wallClockToMs(track.lastSkipped),
      added,
      collected: context.importedAt,
      timeZone: context.timeZone,
    },
    provenance: { kind: 'other', source: 'iPod import', device: context.model || context.label, date: isoDay(added), note: `Copied from ${context.label} on ${isoDay(context.importedAt)}` },
  };
}

/** Counts for the page: what an import would copy, and what it leaves and why. */
export function summarize(scan, inLibrary, skipExisting) {
  // Which tracks are protected or video is the native part's call (one rule, in Rust); the scan lists them.
  const tracks = scan.database.tracks, missing = new Set(scan.missing || []), locked = new Set(scan.protected || []), video = new Set(scan.video || []);
  const counts = { total: tracks.length, protected: 0, video: 0, missing: 0, inLibrary: 0, toCopy: 0, rated: 0, played: 0 };
  for (const track of tracks) {
    if (track.rating) counts.rated++;
    if (track.playCount) counts.played++;
    if (locked.has(track.id)) counts.protected++;
    else if (video.has(track.id)) counts.video++;
    else if (skipExisting && inLibrary.has(track.id)) counts.inLibrary++;
    else if (missing.has(track.id)) counts.missing++;
    else counts.toCopy++;
  }
  return counts;
}

const OPEN_ERRORS = {
  'not-an-ipod': 'This folder holds no iPod music library (no iPod_Control folder).',
  'ios-device': "This is an iPhone or iPod touch library. Those aren't supported yet.",
  'compressed-database': "This iPod keeps a compressed library (iPod nano 5th generation and later). Those aren't supported yet.",
  'database-damaged': "The iPod's music database is damaged.",
  unreadable: "The iPod's music database couldn't be read.",
};
const COPY_ERRORS = {
  'source-unreadable': "Couldn't be read from the iPod",
  'destination-unwritable': "Couldn't be written to the library folder",
  'verify-mismatch': "The copy didn't match the iPod's file",
  'destination-exists': 'A file with that name appeared during the import',
};

/** A sentence for an error the native part reported ({ code, detail } or a plain message). */
export function errorText(error) {
  if (error && typeof error === 'object' && error.code) return OPEN_ERRORS[error.code] || COPY_ERRORS[error.code] || error.detail || error.code;
  return String(error?.message || error || 'Unknown error');
}
