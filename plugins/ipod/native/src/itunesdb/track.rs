//! Tracks (`mhit`) and their text fields (`mhod`).
use super::records::{optional_u16, optional_u32, optional_u64, optional_u8, read_string_mhod, Bytes};
use super::{DbError, WallClock};
use serde::Serialize;

// Field offsets inside an `mhit` header. Older databases have shorter headers; a field past the end reads as absent.
const FIELD_STRING_COUNT: usize = 0x0C;
const FIELD_ID: usize = 0x10;
const FIELD_FILE_TYPE: usize = 0x18;
const FIELD_COMPILATION: usize = 0x1E;
const FIELD_RATING: usize = 0x1F;
const FIELD_SIZE: usize = 0x24;
const FIELD_LENGTH_MS: usize = 0x28;
const FIELD_TRACK_NUMBER: usize = 0x2C;
const FIELD_TRACK_COUNT: usize = 0x30;
const FIELD_YEAR: usize = 0x34;
const FIELD_BITRATE: usize = 0x38;
/// The sample rate in Hz, times 0x10000.
const FIELD_SAMPLE_RATE: usize = 0x3C;
/// Total plays, including those the last sync folded in from the "Play Counts" file.
const FIELD_PLAY_COUNT: usize = 0x50;
/// The plays the last sync added (matched Finder's log on the real database; not a total).
const FIELD_PLAYS_AT_LAST_SYNC: usize = 0x54;
const FIELD_LAST_PLAYED: usize = 0x58;
const FIELD_DISC_NUMBER: usize = 0x5C;
const FIELD_DISC_COUNT: usize = 0x60;
/// Non-zero for a track bought with FairPlay protection (the buyer's account): it can't be imported.
const FIELD_DRM_USER_ID: usize = 0x64;
const FIELD_DATE_ADDED: usize = 0x68;
const FIELD_DB_ID: usize = 0x70;
const FIELD_BPM: usize = 0x7A;
const FIELD_SKIP_COUNT: usize = 0x9C;
const FIELD_LAST_SKIPPED: usize = 0xA0;
const FIELD_MEDIA_TYPE: usize = 0xD0;

const SAMPLE_RATE_SHIFT: u32 = 16;
/// Media-type bits that mean the track has a picture: video, music video, TV show.
const MEDIA_VIDEO_BITS: u32 = 0x02 | 0x20 | 0x40;
/// A guard against a damaged count: no click-wheel iPod held more tracks than this.
const MAX_PREALLOCATED_TRACKS: u32 = 100_000;

// Text field types (`mhod`).
const STRING_TITLE: u32 = 1;
const STRING_LOCATION: u32 = 2;
const STRING_ALBUM: u32 = 3;
const STRING_ARTIST: u32 = 4;
const STRING_GENRE: u32 = 5;
const STRING_KIND: u32 = 6;
const STRING_COMMENT: u32 = 8;
const STRING_COMPOSER: u32 = 12;
const STRING_GROUPING: u32 = 13;
const STRING_ALBUM_ARTIST: u32 = 22;

/// Types 15 to 17 are podcast addresses and chapter data, and 50 and up hold playlist data: not text in this layout.
fn is_text_type(kind: u32) -> bool {
    matches!(kind, 1..=14 | 18..=31)
}

/// File extensions of protected formats: FairPlay (`m4p`, `m4v` bought with protection is caught by the user id) and
/// Audible.
const PROTECTED_EXTENSIONS: &[&str] = &["m4p", "aa", "aax"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
    Audio,
    Video,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: u32,
    #[serde(serialize_with = "super::hex_u64")]
    pub db_id: u64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub genre: String,
    pub composer: String,
    pub comment: String,
    pub grouping: String,
    /// The kind as iTunes described it, e.g. "MPEG audio file".
    pub kind: String,
    /// Where the file is, colon-separated from the iPod's root: `:iPod_Control:Music:F00:ABCD.mp3`.
    pub location: String,
    pub file_type: String,
    pub size: u32,
    pub length_ms: u32,
    pub track_number: u32,
    pub track_count: u32,
    pub disc_number: u32,
    pub disc_count: u32,
    pub year: u32,
    pub bitrate: u32,
    pub sample_rate: u32,
    pub compilation: bool,
    /// 0 to 100: twenty per star.
    pub rating: u8,
    pub play_count: u32,
    pub plays_at_last_sync: u32,
    pub last_played: WallClock,
    pub skip_count: u32,
    pub last_skipped: WallClock,
    pub date_added: WallClock,
    pub drm_user_id: u32,
    pub bpm: u16,
    pub media: Option<MediaKind>,
}

impl Track {
    /// The file's extension, lower-case, from its location.
    pub fn extension(&self) -> String {
        let name = self.location.rsplit(':').next().unwrap_or("");
        match name.rsplit_once('.') {
            Some((_, ext)) => ext.to_ascii_lowercase(),
            None => String::new(),
        }
    }

    /// Copy-protected: bought with FairPlay, or an Audible book. These can't be played outside Apple's software.
    pub fn is_protected(&self) -> bool {
        self.drm_user_id != 0 || self.file_type == "M4P" || PROTECTED_EXTENSIONS.contains(&self.extension().as_str())
    }

    pub fn is_video(&self) -> bool {
        self.media == Some(MediaKind::Video)
    }

    /// The rating in stars, 0 to 5.
    pub fn stars(&self) -> f32 {
        f32::from(self.rating.min(100)) / 20.0
    }
}

fn field(bytes: &Bytes, record: usize, header_len: usize, offset: usize) -> Result<u32, DbError> {
    Ok(optional_u32(bytes, record, header_len, offset)?.unwrap_or(0))
}

/// The track list (`mhlt`) at `offset`, inside a section ending at `limit`.
pub fn read_list(bytes: &Bytes, offset: usize, limit: usize) -> Result<Vec<Track>, DbError> {
    let list = bytes.header(offset, b"mhlt")?;
    let count = list.third;
    let mut tracks = Vec::with_capacity(count.min(MAX_PREALLOCATED_TRACKS) as usize);
    let mut at = offset + list.header_len;
    for _ in 0..count {
        if at >= limit {
            return Err(DbError::at(at, "fewer tracks than the track list says"));
        }
        let (track, next) = read_track(bytes, at, limit)?;
        tracks.push(track);
        at = next;
    }
    Ok(tracks)
}

fn read_track(bytes: &Bytes, at: usize, limit: usize) -> Result<(Track, usize), DbError> {
    let header = bytes.header(at, b"mhit")?;
    let end = bytes.record_end(at, &header, limit)?;
    let hl = header.header_len;
    let file_type_raw = optional_u32(bytes, at, hl, FIELD_FILE_TYPE)?.unwrap_or(0);
    let file_type: String = file_type_raw.to_be_bytes().iter().map(|&b| b as char).collect();
    let media = optional_u32(bytes, at, hl, FIELD_MEDIA_TYPE)?.map(|bits| {
        if bits & MEDIA_VIDEO_BITS != 0 {
            MediaKind::Video
        } else {
            MediaKind::Audio
        }
    });
    let mut track = Track {
        id: field(bytes, at, hl, FIELD_ID)?,
        db_id: optional_u64(bytes, at, hl, FIELD_DB_ID)?.unwrap_or(0),
        file_type: file_type.trim().to_string(),
        size: field(bytes, at, hl, FIELD_SIZE)?,
        length_ms: field(bytes, at, hl, FIELD_LENGTH_MS)?,
        track_number: field(bytes, at, hl, FIELD_TRACK_NUMBER)?,
        track_count: field(bytes, at, hl, FIELD_TRACK_COUNT)?,
        disc_number: field(bytes, at, hl, FIELD_DISC_NUMBER)?,
        disc_count: field(bytes, at, hl, FIELD_DISC_COUNT)?,
        year: field(bytes, at, hl, FIELD_YEAR)?,
        bitrate: field(bytes, at, hl, FIELD_BITRATE)?,
        sample_rate: field(bytes, at, hl, FIELD_SAMPLE_RATE)? >> SAMPLE_RATE_SHIFT,
        compilation: optional_u8(bytes, at, hl, FIELD_COMPILATION)?.unwrap_or(0) != 0,
        rating: optional_u8(bytes, at, hl, FIELD_RATING)?.unwrap_or(0),
        play_count: field(bytes, at, hl, FIELD_PLAY_COUNT)?,
        plays_at_last_sync: field(bytes, at, hl, FIELD_PLAYS_AT_LAST_SYNC)?,
        last_played: WallClock(field(bytes, at, hl, FIELD_LAST_PLAYED)?),
        skip_count: field(bytes, at, hl, FIELD_SKIP_COUNT)?,
        last_skipped: WallClock(field(bytes, at, hl, FIELD_LAST_SKIPPED)?),
        date_added: WallClock(field(bytes, at, hl, FIELD_DATE_ADDED)?),
        drm_user_id: field(bytes, at, hl, FIELD_DRM_USER_ID)?,
        bpm: optional_u16(bytes, at, hl, FIELD_BPM)?.unwrap_or(0),
        media,
        ..Track::default()
    };
    let string_count = bytes.u32_at(at + FIELD_STRING_COUNT)?;
    let mut child = at + hl;
    for _ in 0..string_count {
        if child >= end {
            break;
        }
        let mhod = bytes.header(child, b"mhod")?;
        let child_end = bytes.record_end(child, &mhod, end)?;
        let kind = bytes.u32_at(child + 12)?;
        if is_text_type(kind) {
            let text = read_string_mhod(bytes, child, mhod.header_len, child_end)?;
            set_text(&mut track, kind, text);
        }
        child = child_end;
    }
    Ok((track, end))
}

fn set_text(track: &mut Track, kind: u32, text: String) {
    match kind {
        STRING_TITLE => track.title = text,
        STRING_LOCATION => track.location = text,
        STRING_ALBUM => track.album = text,
        STRING_ARTIST => track.artist = text,
        STRING_GENRE => track.genre = text,
        STRING_KIND => track.kind = text,
        STRING_COMMENT => track.comment = text,
        STRING_COMPOSER => track.composer = text,
        STRING_GROUPING => track.grouping = text,
        STRING_ALBUM_ARTIST => track.album_artist = text,
        _ => {}
    }
}
