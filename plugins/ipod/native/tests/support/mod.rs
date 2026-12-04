//! Test fixtures: builds iTunesDB and "Play Counts" files in the layout the reader expects, and fake iPod folders.
//! This is a test writer only, not the product's database writer (sync will need its own, with round-trip tests).
#![allow(dead_code)]
use std::path::{Path, PathBuf};

pub const MAC_EPOCH_TO_UNIX_SECONDS: u32 = 2_082_844_800;
const MHBD_HEADER_LEN: u32 = 104;
const MHSD_HEADER_LEN: u32 = 96;
const LIST_HEADER_LEN: u32 = 92;
const MHOD_HEADER_LEN: u32 = 24;
const MHYP_HEADER_LEN: u32 = 108;
const MHIP_HEADER_LEN: u32 = 76;
/// The track header length of recent databases (the real one on 2026-12-03 used 624).
pub const MHIT_HEADER_LEN_RECENT: u32 = 624;
/// An old database's track header: everything from the skip count on is absent.
pub const MHIT_HEADER_LEN_OLD: u32 = 156;

#[derive(Clone, Debug, Default)]
pub struct FixtureTrack {
    pub id: u32,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub location: String,
    pub file_type: [u8; 4],
    pub rating: u8,
    pub play_count: u32,
    pub last_played: u32,
    pub date_added: u32,
    pub skip_count: u32,
    pub drm_user_id: u32,
    pub track_number: u32,
    pub year: u32,
    pub compilation: bool,
    pub media_type: u32,
}

impl FixtureTrack {
    pub fn new(id: u32, title: &str, location: &str) -> Self {
        FixtureTrack {
            id,
            title: title.into(),
            artist: "Artist".into(),
            album: "Album".into(),
            location: location.into(),
            file_type: *b"MP3 ",
            track_number: id,
            media_type: 1,
            ..Default::default()
        }
    }
}

fn put_u32(buffer: &mut [u8], offset: usize, value: u32) {
    buffer[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn header(tag: &[u8; 4], header_len: u32) -> Vec<u8> {
    let mut record = vec![0u8; header_len as usize];
    record[..4].copy_from_slice(tag);
    put_u32(&mut record, 4, header_len);
    record
}

fn string_mhod(kind: u32, text: &str) -> Vec<u8> {
    let utf16: Vec<u8> = text.encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect();
    let mut record = header(b"mhod", MHOD_HEADER_LEN);
    put_u32(&mut record, 12, kind);
    let mut body = vec![0u8; 16];
    put_u32(&mut body, 0, 1);
    put_u32(&mut body, 4, utf16.len() as u32);
    record.extend(body);
    record.extend(utf16);
    let total = record.len() as u32;
    put_u32(&mut record, 8, total);
    record
}

fn track_record(track: &FixtureTrack, header_len: u32) -> Vec<u8> {
    let mut record = header(b"mhit", header_len);
    let mut set = |offset: usize, value: u32| {
        if offset + 4 <= header_len as usize {
            put_u32(&mut record, offset, value);
        }
    };
    set(0x10, track.id);
    set(0x18, u32::from_be_bytes(track.file_type));
    set(0x2C, track.track_number);
    set(0x34, track.year);
    set(0x50, track.play_count);
    set(0x58, track.last_played);
    set(0x64, track.drm_user_id);
    set(0x68, track.date_added);
    set(0x9C, track.skip_count);
    set(0xD0, track.media_type);
    record[0x1E] = track.compilation as u8;
    record[0x1F] = track.rating;
    let strings: Vec<Vec<u8>> = [(1, &track.title), (2, &track.location), (3, &track.album), (4, &track.artist), (22, &track.album_artist)]
        .into_iter()
        .filter(|(_, text)| !text.is_empty())
        .map(|(kind, text)| string_mhod(kind, text))
        .collect();
    put_u32(&mut record, 0x0C, strings.len() as u32);
    for string in strings {
        record.extend(string);
    }
    let total = record.len() as u32;
    put_u32(&mut record, 8, total);
    record
}

fn playlist_record(name: &str, is_master: bool, track_ids: &[u32]) -> Vec<u8> {
    let mut record = header(b"mhyp", MHYP_HEADER_LEN);
    put_u32(&mut record, 0x0C, 1);
    put_u32(&mut record, 0x10, track_ids.len() as u32);
    record[0x14] = is_master as u8;
    record.extend(string_mhod(1, name));
    for id in track_ids {
        let mut item = header(b"mhip", MHIP_HEADER_LEN);
        put_u32(&mut item, 0x18, *id);
        let total = item.len() as u32;
        put_u32(&mut item, 8, total);
        record.extend(item);
    }
    let total = record.len() as u32;
    put_u32(&mut record, 8, total);
    record
}

fn section(kind: u32, list_tag: &[u8; 4], count: u32, children: Vec<u8>) -> Vec<u8> {
    let mut record = header(b"mhsd", MHSD_HEADER_LEN);
    put_u32(&mut record, 12, kind);
    let mut list = header(list_tag, LIST_HEADER_LEN);
    put_u32(&mut list, 8, count);
    record.extend(list);
    record.extend(children);
    let total = record.len() as u32;
    put_u32(&mut record, 8, total);
    record
}

/// A whole database: the tracks, a master playlist of all of them, and the given playlists.
pub fn database(tracks: &[FixtureTrack], playlists: &[(&str, Vec<u32>)], track_header_len: u32) -> Vec<u8> {
    let track_bytes: Vec<u8> = tracks.iter().flat_map(|t| track_record(t, track_header_len)).collect();
    let all_ids: Vec<u32> = tracks.iter().map(|t| t.id).collect();
    let mut playlist_bytes = playlist_record("iPod", true, &all_ids);
    for (name, ids) in playlists {
        playlist_bytes.extend(playlist_record(name, false, ids));
    }
    let mut db = header(b"mhbd", MHBD_HEADER_LEN);
    put_u32(&mut db, 12, 1);
    put_u32(&mut db, 16, 0x75);
    put_u32(&mut db, 20, 2);
    db.extend(section(1, b"mhlt", tracks.len() as u32, track_bytes));
    db.extend(section(2, b"mhlp", 1 + playlists.len() as u32, playlist_bytes));
    let total = db.len() as u32;
    put_u32(&mut db, 8, total);
    db
}

/// A "Play Counts" file: (plays, last played, rating, skips) per track, in database order.
pub fn play_counts(entries: &[(u32, u32, u32, u32)]) -> Vec<u8> {
    const HEADER_LEN: u32 = 0x60;
    const ENTRY_LEN: u32 = 0x1C;
    let mut data = header(b"mhdp", HEADER_LEN);
    put_u32(&mut data, 8, ENTRY_LEN);
    put_u32(&mut data, 12, entries.len() as u32);
    for (plays, last_played, rating, skips) in entries {
        let mut entry = vec![0u8; ENTRY_LEN as usize];
        put_u32(&mut entry, 0x00, *plays);
        put_u32(&mut entry, 0x04, *last_played);
        put_u32(&mut entry, 0x0C, *rating);
        put_u32(&mut entry, 0x14, *skips);
        data.extend(entry);
    }
    data
}

/// A folder removed when dropped. Unique per test; under the system's temporary folder.
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(label: &str) -> Self {
        static COUNTER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!("bootleg-ipod-test-{}-{label}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("temporary folder");
        TempDir(path)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        set_tree_writable(&self.0);
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A fake iPod: the database and, for each track whose `location` should exist, a small file with its own bytes.
pub fn fake_ipod(root: &Path, tracks: &[FixtureTrack], files: &[(&str, &[u8])], play_count_file: Option<Vec<u8>>) {
    let itunes = root.join("iPod_Control").join("iTunes");
    std::fs::create_dir_all(&itunes).unwrap();
    std::fs::write(itunes.join("iTunesDB"), database(tracks, &[], MHIT_HEADER_LEN_RECENT)).unwrap();
    if let Some(data) = play_count_file {
        std::fs::write(itunes.join("Play Counts"), data).unwrap();
    }
    for (location, bytes) in files {
        let path = location.split(':').filter(|p| !p.is_empty()).fold(root.to_path_buf(), |path, part| path.join(part));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }
}

/// Makes every file and folder under `root` read-only (so a test proves nothing writes there).
pub fn set_tree_read_only(root: &Path) {
    walk(root, &|path, is_dir| set_mode(path, is_dir, false));
}

pub fn set_tree_writable(root: &Path) {
    walk(root, &|path, is_dir| set_mode(path, is_dir, true));
}

fn walk(path: &Path, apply: &dyn Fn(&Path, bool)) {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return };
    if meta.is_dir() {
        // Make a folder enterable before reading it, and lock it only after its contents.
        apply(path, true);
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                walk(&entry.path(), apply);
            }
        }
    }
    apply(path, meta.is_dir());
}

fn set_mode(path: &Path, is_dir: bool, writable: bool) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = match (is_dir, writable) {
            (true, true) => 0o755,
            (true, false) => 0o555,
            (false, true) => 0o644,
            (false, false) => 0o444,
        };
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode));
    }
    #[cfg(not(unix))]
    {
        let _ = is_dir;
        if let Ok(meta) = std::fs::metadata(path) {
            let mut permissions = meta.permissions();
            permissions.set_readonly(!writable);
            let _ = std::fs::set_permissions(path, permissions);
        }
    }
}
