//! Playlists (`mhyp`) and their items (`mhip`). The first playlist is the "master" list of every track; smart
//! playlists carry their rules in extra data objects, which are skipped, and their current members as items.
use super::records::{optional_u64, optional_u8, read_string_mhod, Bytes};
use super::DbError;
use serde::Serialize;

const FIELD_STRING_COUNT: usize = 0x0C;
const FIELD_ITEM_COUNT: usize = 0x10;
const FIELD_IS_MASTER: usize = 0x14;
const FIELD_PLAYLIST_ID: usize = 0x1C;
/// Inside an item (`mhip`): the id of the track it plays.
const ITEM_FIELD_TRACK_ID: usize = 0x18;
const STRING_TITLE: u32 = 1;
/// A guard against a damaged count.
const MAX_PREALLOCATED: u32 = 100_000;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    #[serde(serialize_with = "super::hex_u64")]
    pub id: u64,
    pub name: String,
    pub is_master: bool,
    pub track_ids: Vec<u32>,
}

/// The playlist list (`mhlp`) at `offset`, inside a section ending at `limit`.
pub fn read_list(bytes: &Bytes, offset: usize, limit: usize) -> Result<Vec<Playlist>, DbError> {
    let list = bytes.header(offset, b"mhlp")?;
    let count = list.third;
    let mut playlists = Vec::with_capacity(count.min(MAX_PREALLOCATED) as usize);
    let mut at = offset + list.header_len;
    for _ in 0..count {
        if at >= limit {
            return Err(DbError::at(at, "fewer playlists than the playlist list says"));
        }
        let (playlist, next) = read_playlist(bytes, at, limit)?;
        playlists.push(playlist);
        at = next;
    }
    Ok(playlists)
}

fn read_playlist(bytes: &Bytes, at: usize, limit: usize) -> Result<(Playlist, usize), DbError> {
    let header = bytes.header(at, b"mhyp")?;
    let end = bytes.record_end(at, &header, limit)?;
    let hl = header.header_len;
    let string_count = bytes.u32_at(at + FIELD_STRING_COUNT)?;
    let item_count = bytes.u32_at(at + FIELD_ITEM_COUNT)?;
    let mut playlist = Playlist {
        id: optional_u64(bytes, at, hl, FIELD_PLAYLIST_ID)?.unwrap_or(0),
        is_master: optional_u8(bytes, at, hl, FIELD_IS_MASTER)?.unwrap_or(0) != 0,
        track_ids: Vec::with_capacity(item_count.min(MAX_PREALLOCATED) as usize),
        ..Playlist::default()
    };
    // The data objects come first, then the items; each item carries its own data object inside its length.
    let mut child = at + hl;
    for _ in 0..string_count {
        if child >= end {
            break;
        }
        let mhod = bytes.header(child, b"mhod")?;
        let child_end = bytes.record_end(child, &mhod, end)?;
        if bytes.u32_at(child + 12)? == STRING_TITLE {
            playlist.name = read_string_mhod(bytes, child, mhod.header_len, child_end)?;
        }
        child = child_end;
    }
    for _ in 0..item_count {
        if child >= end {
            return Err(DbError::at(child, "fewer items than the playlist says"));
        }
        let item = bytes.header(child, b"mhip")?;
        let item_end = bytes.record_end(child, &item, end)?;
        playlist.track_ids.push(bytes.u32_at(child + ITEM_FIELD_TRACK_ID)?);
        child = item_end;
    }
    Ok((playlist, end))
}
