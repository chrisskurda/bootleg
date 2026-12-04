//! Opening an iPod, or a copy of one: finding its database and resolving each track's file. Everything is opened
//! read-only (SAFE-BOOTLEG-017). A track's location comes from the device, so it is resolved one plain name at a time
//! inside the iPod's folder: no `..`, no drive or root prefix, and no symbolic links are followed.
use crate::itunesdb::{self, Database, DbError};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

const CONTROL_DIR: &str = "iPod_Control";
const ITUNES_DIR: &str = "iTunes";
const DATABASE_FILE: &str = "iTunesDB";
/// The nano 5th generation and later keep a compressed database (and SQLite files) instead: not readable here.
const COMPRESSED_DATABASE_FILE: &str = "iTunesCDB";
const PLAY_COUNTS_FILE: &str = "Play Counts";
const DEVICE_DIR: &str = "Device";
const SYSINFO_FILE: &str = "SysInfo";
/// An iPhone or iPod touch keeps its library here, reached over Apple's file service rather than as a disk.
const IOS_CONTROL_DIR: &str = "iTunes_Control";
/// The largest database read: a full 160 GB iPod classic's is tens of megabytes.
const MAX_DATABASE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_SMALL_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// Why a folder can't be opened as an iPod. `code` is stable for the page to choose its message by.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenError {
    pub code: &'static str,
    pub detail: String,
}

impl OpenError {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        OpenError { code, detail: detail.into() }
    }
}

impl std::fmt::Display for OpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}

impl std::error::Error for OpenError {}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ipod {
    pub root: PathBuf,
    pub database: Database,
    /// Tracks changed by a "Play Counts" file not yet folded into the database.
    pub play_counts_applied: usize,
    /// Problems that didn't stop the iPod from opening, as codes (for example a damaged "Play Counts" file).
    pub warnings: Vec<String>,
    /// `iPod_Control/Device/SysInfo` as key/value pairs (`ModelNumStr`, `FirewireGuid`, …); often empty.
    pub sysinfo: BTreeMap<String, String>,
}

/// What a folder holds, judged by its folder names alone (nothing is read): `ipod`, `ios-device`, or nothing.
pub fn probe(root: &Path) -> Option<&'static str> {
    if find_child(root, CONTROL_DIR).and_then(|control| find_child(&control, ITUNES_DIR)).is_some() {
        Some("ipod")
    } else if find_child(root, IOS_CONTROL_DIR).is_some() {
        Some("ios-device")
    } else {
        None
    }
}

pub fn open(root: &Path) -> Result<Ipod, OpenError> {
    let control = match find_child(root, CONTROL_DIR) {
        Some(dir) => dir,
        None if find_child(root, IOS_CONTROL_DIR).is_some() => {
            return Err(OpenError::new("ios-device", "an iPhone or iPod touch library"))
        }
        None => return Err(OpenError::new("not-an-ipod", "no iPod_Control folder")),
    };
    let itunes = find_child(&control, ITUNES_DIR).ok_or_else(|| OpenError::new("not-an-ipod", "no iTunes folder"))?;
    let database_path = match find_child(&itunes, DATABASE_FILE) {
        Some(path) => path,
        None if find_child(&itunes, COMPRESSED_DATABASE_FILE).is_some() => {
            return Err(OpenError::new("compressed-database", "iTunesCDB (iPod nano 5th generation or later)"))
        }
        None => return Err(OpenError::new("not-an-ipod", "no iTunesDB")),
    };
    let data = read_limited(&database_path, MAX_DATABASE_BYTES)?;
    let mut database = itunesdb::read(&data).map_err(database_error)?;

    let mut warnings = Vec::new();
    let mut play_counts_applied = 0;
    if let Some(path) = find_child(&itunes, PLAY_COUNTS_FILE) {
        match read_limited(&path, MAX_SMALL_FILE_BYTES).and_then(|d| itunesdb::read_play_counts(&d).map_err(database_error)) {
            Ok(entries) => play_counts_applied = itunesdb::apply_play_counts(&mut database, &entries),
            Err(_) => warnings.push("play-counts-unreadable".to_string()),
        }
    }
    let sysinfo = find_child(&control, DEVICE_DIR)
        .and_then(|dir| find_child(&dir, SYSINFO_FILE))
        .and_then(|path| read_limited(&path, MAX_SMALL_FILE_BYTES).ok())
        .map(|data| parse_sysinfo(&String::from_utf8_lossy(&data)))
        .unwrap_or_default();
    Ok(Ipod { root: root.to_path_buf(), database, play_counts_applied, warnings, sysinfo })
}

impl Ipod {
    /// The file a track's location names, if it exists inside the iPod's folder.
    pub fn resolve(&self, location: &str) -> Option<PathBuf> {
        let mut path = self.root.clone();
        let mut parts = 0;
        for part in location.split(':').filter(|part| !part.is_empty()) {
            if !is_plain_name(part) {
                return None;
            }
            path = find_child(&path, part)?;
            parts += 1;
        }
        let is_file = std::fs::symlink_metadata(&path).map(|m| m.is_file()).unwrap_or(false);
        (parts > 0 && is_file).then_some(path)
    }
}

fn database_error(error: DbError) -> OpenError {
    OpenError::new("database-damaged", error.to_string())
}

/// One path component that names something inside its folder: not `.`, `..`, a root, or a drive.
fn is_plain_name(part: &str) -> bool {
    if part.contains(['/', '\\', '\0']) {
        return false;
    }
    let mut components = Path::new(part).components();
    matches!((components.next(), components.next()), (Some(Component::Normal(_)), None))
}

/// `dir/name`, matched without regard to ASCII case (an iPod's FAT or HFS+ disk ignores case; a copy on a
/// case-sensitive disk may not). Symbolic links are never returned.
fn find_child(dir: &Path, name: &str) -> Option<PathBuf> {
    let exact = dir.join(name);
    if let Ok(meta) = std::fs::symlink_metadata(&exact) {
        return (!meta.file_type().is_symlink()).then_some(exact);
    }
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let entry_name = entry.file_name();
        let Some(entry_name) = entry_name.to_str() else { continue };
        if entry_name.eq_ignore_ascii_case(name) {
            let is_symlink = entry.file_type().map(|t| t.is_symlink()).unwrap_or(true);
            return (!is_symlink).then(|| entry.path());
        }
    }
    None
}

fn read_limited(path: &Path, max: u64) -> Result<Vec<u8>, OpenError> {
    let size = std::fs::metadata(path).map_err(|e| OpenError::new("unreadable", format!("{}: {e}", path.display())))?.len();
    if size > max {
        return Err(OpenError::new("unreadable", format!("{} is {size} bytes, more than {max}", path.display())));
    }
    std::fs::read(path).map_err(|e| OpenError::new("unreadable", format!("{}: {e}", path.display())))
}

/// `SysInfo` lines read `Key: Value`.
fn parse_sysinfo(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .filter_map(|line| line.split_once(':'))
        .map(|(key, value)| (key.trim().to_string(), value.trim().to_string()))
        .filter(|(key, _)| !key.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_names_are_followed() {
        assert!(is_plain_name("F00"));
        assert!(is_plain_name("ABCD.mp3"));
        assert!(!is_plain_name(".."));
        assert!(!is_plain_name("."));
        assert!(!is_plain_name("a/b"));
        assert!(!is_plain_name("a\\b"));
        assert!(!is_plain_name("/etc"));
    }

    #[test]
    fn sysinfo_lines_become_pairs() {
        let info = parse_sysinfo("ModelNumStr: xA101\nFirewireGuid: 0x000A270000000001\n\nnot a pair\n");
        assert_eq!(info.get("ModelNumStr").map(String::as_str), Some("xA101"));
        assert_eq!(info.len(), 2);
    }
}
