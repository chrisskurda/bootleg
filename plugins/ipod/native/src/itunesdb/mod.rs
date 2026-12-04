//! Reader for the music database of a click-wheel iPod: `iPod_Control/iTunes/iTunesDB`, plus the "Play Counts" file
//! the iPod writes between syncs. Reading only; nothing here writes a database.
//!
//! The layout follows the iPodLinux wiki's description of the format, checked field by field against a real database
//! (793 tracks, version 0x75, rewritten by macOS 27's Finder) on 2026-12-03. Records nest:
//! `mhbd` (database) → `mhsd` (section) → `mhlt` (track list) → `mhit` (track) → `mhod` (strings), and
//! `mhsd` → `mhlp` (playlist list) → `mhyp` (playlist) → `mhip` (item). Each header states its own length, and newer
//! versions add fields at the end of a header, so a field past an older header's end is simply absent.
//!
//! Times are seconds since 1904-01-01 in the **local wall-clock time** of the computer that last synced the iPod, not
//! UTC (checked against Finder's own log of the same database). `WallClock` keeps them that way; converting to an
//! instant needs a time zone, which the caller chooses and records.
mod play_counts;
mod playlist;
mod records;
mod track;

pub use play_counts::{read_play_counts, PlayCountEntry};
pub use playlist::Playlist;
pub use track::{MediaKind, Track};

use records::Bytes;
use serde::{Serialize, Serializer};

/// Section types inside the database (`mhsd`).
const SECTION_TRACKS: u32 = 1;
const SECTION_PLAYLISTS: u32 = 2;
const SECTION_PODCAST_PLAYLISTS: u32 = 3;

/// Seconds between 1904-01-01 and 1970-01-01.
const MAC_EPOCH_TO_UNIX_SECONDS: i64 = 2_082_844_800;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DbError {
    pub offset: usize,
    pub reason: String,
}

impl DbError {
    pub fn at(offset: usize, reason: &str) -> Self {
        DbError { offset, reason: reason.to_string() }
    }
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the iPod's database is damaged at byte {}: {}", self.offset, self.reason)
    }
}

impl std::error::Error for DbError {}

/// A time as the iPod stores it: wall-clock seconds since 1904, in an unknown time zone. Zero means "never".
/// It goes to JS as the wall-clock reading in seconds since 1970 (as if UTC), or null; the page reads it in a zone.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct WallClock(pub u32);

impl Serialize for WallClock {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.as_naive_unix_seconds().serialize(serializer)
    }
}

/// A 64-bit id as 16 hex digits: a JS number would round it.
pub(crate) fn hex_u64<S: Serializer>(value: &u64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&format!("{value:016x}"))
}

impl WallClock {
    /// The wall-clock reading as seconds since 1970, as if it were UTC. `None` for "never".
    pub fn as_naive_unix_seconds(self) -> Option<i64> {
        if self.0 == 0 {
            return None;
        }
        Some(self.0 as i64 - MAC_EPOCH_TO_UNIX_SECONDS)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Database {
    pub version: u32,
    #[serde(serialize_with = "hex_u64")]
    pub id: u64,
    pub tracks: Vec<Track>,
    pub playlists: Vec<Playlist>,
}

/// Reads a whole iTunesDB. Sections this reader doesn't know are skipped; a damaged record is an error.
pub fn read(data: &[u8]) -> Result<Database, DbError> {
    let bytes = Bytes::new(data);
    let root = bytes.header(0, b"mhbd")?;
    let total = bytes.record_end(0, &root, data.len())?;
    let version = bytes.u32_at(16)?;
    let section_count = bytes.u32_at(20)?;
    let id = bytes.u64_at(24)?;

    let mut tracks = Vec::new();
    let mut playlists = None;
    let mut podcast_playlists = None;
    let mut offset = root.header_len;
    for _ in 0..section_count {
        if offset >= total {
            break;
        }
        let section = bytes.header(offset, b"mhsd")?;
        let end = bytes.record_end(offset, &section, total)?;
        let kind = bytes.u32_at(offset + 12)?;
        let list = offset + section.header_len;
        match kind {
            SECTION_TRACKS => tracks = track::read_list(&bytes, list, end)?,
            SECTION_PLAYLISTS => playlists = Some(playlist::read_list(&bytes, list, end)?),
            SECTION_PODCAST_PLAYLISTS => podcast_playlists = Some(playlist::read_list(&bytes, list, end)?),
            _ => {}
        }
        offset = end;
    }
    // Section 3 repeats the playlists with podcasts grouped; it stands in only when section 2 is missing.
    let playlists = playlists.or(podcast_playlists).unwrap_or_default();
    Ok(Database { version, id, tracks, playlists })
}

/// Folds the iPod's "Play Counts" file into the tracks it describes. Its entries are in track order. Plays and skips
/// add to the database's totals; the later of each pair of dates wins; a rating set on the iPod replaces the
/// database's. Returns how many tracks changed.
pub fn apply_play_counts(database: &mut Database, entries: &[PlayCountEntry]) -> usize {
    let mut changed = 0;
    for (track, entry) in database.tracks.iter_mut().zip(entries) {
        if entry.is_empty() {
            continue;
        }
        track.play_count = track.play_count.saturating_add(entry.play_count);
        track.skip_count = track.skip_count.saturating_add(entry.skip_count);
        track.last_played = track.last_played.max(entry.last_played);
        track.last_skipped = track.last_skipped.max(entry.last_skipped);
        if let Some(rating) = entry.rating {
            track.rating = rating;
        }
        changed += 1;
    }
    changed
}
