//! macOS AppleDouble companions (`._<name>`). A Mac writing to FAT or exFAT keeps each file's extended attributes in a
//! hidden `._<name>` file beside it, and macOS tags every file a program writes (`com.apple.provenance`, which cannot be
//! removed), so every file and folder bootleg writes from a Mac gets one. Simple players (speakers, car stereos) list
//! `._01 Song.mp3` as a song and try to play it.
//!
//! Owner, 2026-11-28 (amendment to the manifest rule, docs/adr/2026-11-28-appledouble-companions.md): bootleg removes a
//! companion only when (1) the file or folder it belongs to is bootleg's: a manifest entry, or a folder below the managed
//! folder that holds one; and (2) it really is AppleDouble (it starts with the format's magic number). Anything else
//! named `._…` is never touched.
use crate::Device;
use std::collections::BTreeSet;
use std::io::Read;
use std::path::{Path, PathBuf};

/// AppleDouble files start with this magic number (RFC 1740)
const MAGIC: [u8; 4] = [0x00, 0x05, 0x16, 0x07];

/// `dir/._name` for `dir/name`
pub fn companion(p: &Path) -> Option<PathBuf> {
    let name = p.file_name()?.to_string_lossy();
    if name.starts_with("._") { return None }
    Some(p.with_file_name(format!("._{name}")))
}

fn is_appledouble(p: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(p) else { return false };
    if !meta.is_file() { return false }
    let mut head = [0u8; 4];
    std::fs::File::open(p).and_then(|mut f| f.read_exact(&mut head)).is_ok() && head == MAGIC
}

/// Remove the companion of `p` when there is one and it is AppleDouble; true when one was removed
pub fn remove_companion(p: &Path) -> bool {
    match companion(p) { Some(c) if is_appledouble(&c) => std::fs::remove_file(&c).is_ok(), _ => false }
}

/// Remove the AppleDouble companions of every file in the manifest and of the folders below the managed folder that
/// hold them. Returns how many were removed.
pub fn clean(dev: &Device) -> usize {
    let root = Path::new(&dev.config.root);
    let mut dirs = BTreeSet::new();
    let mut n = 0;
    for e in dev.manifest.iter() {
        if remove_companion(&dev.abs(&e.path)) { n += 1 }
        let mut d = Path::new(&e.path).parent();
        while let Some(rel) = d {
            // folders strictly below the managed folder: the managed folder itself and anything above may be the user's
            if rel.as_os_str().is_empty() || rel == root || !rel.starts_with(root) { break }
            dirs.insert(rel.to_path_buf());
            d = rel.parent();
        }
    }
    for rel in dirs {
        if remove_companion(&dev.abs(&rel.to_string_lossy())) { n += 1 }
    }
    n
}
