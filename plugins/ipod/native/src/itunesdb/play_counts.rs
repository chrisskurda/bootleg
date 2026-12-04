//! The "Play Counts" file (`iPod_Control/iTunes/Play Counts`): what happened on the iPod since its last sync, one
//! entry per track in database order. iTunes (and Finder) fold it into the database and delete it at the next sync,
//! so it is often missing; when present, its plays are not yet in the database's totals.
//!
//! Entry layout (from the iPodLinux wiki, from memory; no real file was available on 2026-12-03 to check it):
//! play count, last played, bookmark, then (in longer entries) rating, an unknown field, skip count, last skipped.
use super::records::Bytes;
use super::{DbError, WallClock};

const FIELD_ENTRY_LEN: usize = 0x08;
const FIELD_ENTRY_COUNT: usize = 0x0C;
const ENTRY_PLAY_COUNT: usize = 0x00;
const ENTRY_LAST_PLAYED: usize = 0x04;
const ENTRY_RATING: usize = 0x0C;
const ENTRY_SKIP_COUNT: usize = 0x14;
const ENTRY_LAST_SKIPPED: usize = 0x18;
const MIN_ENTRY_LEN: usize = 0x0C;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PlayCountEntry {
    pub play_count: u32,
    pub last_played: WallClock,
    /// A rating set on the iPod since the last sync, 0 to 100. A zero is read as "not changed": treating it as
    /// "unrated" could wipe ratings, and there is no real file to show which is meant.
    pub rating: Option<u8>,
    pub skip_count: u32,
    pub last_skipped: WallClock,
}

impl PlayCountEntry {
    pub fn is_empty(&self) -> bool {
        self.play_count == 0 && self.skip_count == 0 && self.rating.is_none()
    }
}

pub fn read_play_counts(data: &[u8]) -> Result<Vec<PlayCountEntry>, DbError> {
    let bytes = Bytes::new(data);
    let header = bytes.header(0, b"mhdp")?;
    let entry_len = bytes.u32_at(FIELD_ENTRY_LEN)? as usize;
    let count = bytes.u32_at(FIELD_ENTRY_COUNT)? as usize;
    if entry_len < MIN_ENTRY_LEN {
        return Err(DbError::at(FIELD_ENTRY_LEN, "play count entries shorter than 12 bytes"));
    }
    let needed = count.checked_mul(entry_len).and_then(|n| n.checked_add(header.header_len));
    if needed.map_or(true, |n| n > data.len()) {
        return Err(DbError::at(0, "the play counts file is shorter than its entries"));
    }
    let field = |entry: usize, offset: usize| -> Result<u32, DbError> {
        if offset + 4 > entry_len {
            return Ok(0);
        }
        bytes.u32_at(entry + offset)
    };
    let mut entries = Vec::with_capacity(count);
    for index in 0..count {
        let entry = header.header_len + index * entry_len;
        let rating = field(entry, ENTRY_RATING)?;
        entries.push(PlayCountEntry {
            play_count: field(entry, ENTRY_PLAY_COUNT)?,
            last_played: WallClock(field(entry, ENTRY_LAST_PLAYED)?),
            rating: if rating == 0 { None } else { Some(rating.min(100) as u8) },
            skip_count: field(entry, ENTRY_SKIP_COUNT)?,
            last_skipped: WallClock(field(entry, ENTRY_LAST_SKIPPED)?),
        });
    }
    Ok(entries)
}
