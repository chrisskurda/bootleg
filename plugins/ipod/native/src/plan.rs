//! What an import copies and where. It reads nothing but which destination names are already taken.
//! Names follow the CD plugin's template (`{albumartist}/{album}/{track} {title}`), so ripped and imported music sit
//! side by side; an existing file is never replaced: a taken name becomes "name (2)".
use crate::device::Ipod;
use crate::itunesdb::Track;
use bootleg_plugin_cd::output::{add_ext, numbered, render, Meta, TrackMeta, DEFAULT_TEMPLATE};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};

/// The album artist for a compilation that names none: a folder-name convention, like the CD plugin's "Unknown Artist".
const COMPILATION_ARTIST: &str = "Various Artists";
/// What `{track}` renders for a track without a number; dropped from the start of the file name.
const NO_TRACK_NUMBER_PREFIX: &str = "00 ";

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub destination: PathBuf,
    /// Empty for the default template.
    pub template: String,
    /// Tracks the page decided not to copy (already in the library).
    pub skip_track_ids: BTreeSet<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SkipReason {
    Protected,
    Video,
    MissingFile,
    AlreadyInLibrary,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    pub track_id: u32,
    pub reason: SkipReason,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedCopy {
    pub track_id: u32,
    pub source: PathBuf,
    pub destination: PathBuf,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub copies: Vec<PlannedCopy>,
    pub skipped: Vec<Skipped>,
}

pub fn plan(ipod: &Ipod, options: &Options) -> Plan {
    let template = if options.template.trim().is_empty() { DEFAULT_TEMPLATE } else { options.template.as_str() };
    let mut taken = HashSet::new();
    let mut result = Plan::default();
    for track in &ipod.database.tracks {
        let skip = |reason| Skipped { track_id: track.id, reason };
        if track.is_protected() {
            result.skipped.push(skip(SkipReason::Protected));
            continue;
        }
        if track.is_video() {
            result.skipped.push(skip(SkipReason::Video));
            continue;
        }
        if options.skip_track_ids.contains(&track.id) {
            result.skipped.push(skip(SkipReason::AlreadyInLibrary));
            continue;
        }
        let Some(source) = ipod.resolve(&track.location) else {
            result.skipped.push(skip(SkipReason::MissingFile));
            continue;
        };
        let stem = options.destination.join(relative_stem(template, track));
        let destination = free_destination(&stem, &track.extension(), &mut taken);
        result.copies.push(PlannedCopy { track_id: track.id, source, destination });
    }
    result
}

/// The track's place under the destination, without the extension.
pub fn relative_stem(template: &str, track: &Track) -> PathBuf {
    let album_artist = if !track.album_artist.is_empty() {
        track.album_artist.clone()
    } else if track.compilation {
        COMPILATION_ARTIST.to_string()
    } else {
        track.artist.clone()
    };
    let meta = Meta {
        album: track.album.clone(),
        album_artist,
        date: if track.year > 0 { track.year.to_string() } else { String::new() },
        genre: track.genre.clone(),
        disc: track.disc_number,
        ..Meta::default()
    };
    let title = if track.title.trim().is_empty() { file_name_stem(&track.location) } else { track.title.clone() };
    let track_meta = TrackMeta {
        number: track.track_number.min(u8::MAX as u32) as u8,
        title,
        artist: track.artist.clone(),
        ..TrackMeta::default()
    };
    let mut stem = render(template, &meta, &track_meta);
    if track.track_number == 0 {
        if let Some(name) = stem.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_prefix(NO_TRACK_NUMBER_PREFIX)) {
            let name = name.to_string();
            stem.set_file_name(name);
        }
    }
    stem
}

fn file_name_stem(location: &str) -> String {
    let name = location.rsplit(':').next().unwrap_or("");
    name.rsplit_once('.').map_or(name, |(stem, _)| stem).to_string()
}

/// `stem.ext`, or "stem (2).ext" and so on when that name is taken on disk or earlier in this plan. Names are compared
/// without regard to case, since the library may sit on a disk that ignores it.
fn free_destination(stem: &Path, ext: &str, taken: &mut HashSet<String>) -> PathBuf {
    let with_ext = |path: &Path| if ext.is_empty() { path.to_path_buf() } else { add_ext(path, ext) };
    let mut candidate = with_ext(stem);
    let mut counter = 2;
    while taken.contains(&case_key(&candidate)) || candidate.exists() {
        candidate = with_ext(&numbered(stem, counter));
        counter += 1;
    }
    taken.insert(case_key(&candidate));
    candidate
}

fn case_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}
