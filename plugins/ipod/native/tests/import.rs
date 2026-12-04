// Import from generated iPod folders: what is copied, where, what is skipped, and that the iPod is never written to.
mod support;

use bootleg_plugin_ipod::{device, import, plan};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use support::*;

const SONG_A: &[u8] = b"ID3 song a bytes";
const SONG_B: &[u8] = b"ID3 song b bytes, a little longer";
const BOUGHT: &[u8] = b"protected bytes";

fn tracks() -> Vec<FixtureTrack> {
    let mut a = FixtureTrack::new(1, "Song A", ":iPod_Control:Music:F00:AAAA.mp3");
    a.artist = "Band".into();
    a.album = "Record".into();
    let mut b = FixtureTrack::new(2, "Song B", ":iPod_Control:Music:F01:BBBB.mp3");
    b.artist = "Band".into();
    b.album = "Record".into();
    let mut bought = FixtureTrack::new(3, "Bought", ":iPod_Control:Music:F01:CCCC.m4p");
    bought.drm_user_id = 7;
    let missing = FixtureTrack::new(4, "Gone", ":iPod_Control:Music:F02:DDDD.mp3");
    let escape = FixtureTrack::new(5, "Escape", ":..:..:outside.mp3");
    vec![a, b, bought, missing, escape]
}

fn make_ipod(root: &Path) {
    fake_ipod(
        root,
        &tracks(),
        &[(":iPod_Control:Music:F00:AAAA.mp3", SONG_A), (":iPod_Control:Music:F01:BBBB.mp3", SONG_B), (":iPod_Control:Music:F01:CCCC.m4p", BOUGHT)],
        None,
    );
}

fn no_hooks_run(plan: &plan::Plan) -> (import::Summary, Vec<import::TrackResult>) {
    let mut results = Vec::new();
    let mut progress = |_: f64, _: &str| {};
    let mut emit = |r: &import::TrackResult| results.push(r.clone());
    let cancelled = || false;
    let summary = import::run(plan, &mut import::Hooks { progress: &mut progress, emit: &mut emit, cancelled: &cancelled });
    (summary, results)
}

/// Every file under `root` with its size, modification time and contents: to prove nothing changed.
fn snapshot(root: &Path) -> BTreeMap<PathBuf, (u64, Option<SystemTime>, Vec<u8>)> {
    let mut out = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                stack.push(path);
            } else {
                out.insert(path.clone(), (meta.len(), meta.modified().ok(), std::fs::read(&path).unwrap()));
            }
        }
    }
    out
}

#[test]
fn imports_from_a_read_only_ipod_and_changes_nothing_on_it() {
    let ipod_dir = TempDir::new("ipod");
    let library = TempDir::new("library");
    make_ipod(ipod_dir.path());
    let before = snapshot(ipod_dir.path());
    set_tree_read_only(ipod_dir.path());

    let ipod = device::open(ipod_dir.path()).expect("opens");
    let plan = plan::plan(&ipod, &plan::Options { destination: library.path().to_path_buf(), ..Default::default() });
    let (summary, results) = no_hooks_run(&plan);

    assert_eq!(summary.copied, 2);
    assert_eq!(summary.failed, 0);
    let reasons: Vec<_> = summary.skipped.iter().map(|s| (s.track_id, format!("{:?}", s.reason))).collect();
    assert_eq!(reasons, vec![(3, "Protected".into()), (4, "MissingFile".into()), (5, "MissingFile".into())]);
    let song_a = library.path().join("Band").join("Record").join("01 Song A.mp3");
    assert_eq!(std::fs::read(&song_a).unwrap(), SONG_A);
    assert_eq!(std::fs::read(library.path().join("Band/Record/02 Song B.mp3")).unwrap(), SONG_B);
    let expected_hash: String = Sha256::digest(SONG_A).iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(results[0].copied.as_ref().unwrap().sha256, expected_hash, "the read-back hash uses the same format");

    set_tree_writable(ipod_dir.path());
    assert_eq!(snapshot(ipod_dir.path()), before, "the iPod's files are byte-for-byte and time-for-time unchanged");
}

#[test]
fn a_location_never_reaches_outside_the_ipod() {
    let parent = TempDir::new("parent");
    let ipod_root = parent.path().join("ipod");
    make_ipod(&ipod_root);
    std::fs::write(parent.path().join("outside.mp3"), b"not on the iPod").unwrap();
    let ipod = device::open(&ipod_root).unwrap();
    assert_eq!(ipod.resolve(":..:outside.mp3"), None);
    assert_eq!(ipod.resolve(":..:..:outside.mp3"), None);
    assert_eq!(ipod.resolve(""), None);
    assert!(ipod.resolve(":iPod_Control:Music:F00:AAAA.mp3").is_some());
    assert!(ipod.resolve(":IPOD_CONTROL:music:f00:aaaa.MP3").is_some(), "case is ignored, as on the iPod's own disk");
}

#[cfg(unix)]
#[test]
fn symbolic_links_on_the_ipod_are_not_followed() {
    let dir = TempDir::new("links");
    let ipod_root = dir.path().join("ipod");
    make_ipod(&ipod_root);
    let secret = dir.path().join("secret.mp3");
    std::fs::write(&secret, b"outside").unwrap();
    std::os::unix::fs::symlink(&secret, ipod_root.join("iPod_Control/Music/F00/LINK.mp3")).unwrap();
    let ipod = device::open(&ipod_root).unwrap();
    assert_eq!(ipod.resolve(":iPod_Control:Music:F00:LINK.mp3"), None);
}

#[test]
fn an_existing_file_is_never_replaced() {
    let ipod_dir = TempDir::new("ipod");
    let library = TempDir::new("library");
    make_ipod(ipod_dir.path());
    let existing = library.path().join("Band/Record/01 Song A.mp3");
    std::fs::create_dir_all(existing.parent().unwrap()).unwrap();
    std::fs::write(&existing, b"the user's own file").unwrap();

    let ipod = device::open(ipod_dir.path()).unwrap();
    let plan = plan::plan(&ipod, &plan::Options { destination: library.path().to_path_buf(), ..Default::default() });
    let (summary, _) = no_hooks_run(&plan);
    assert_eq!(summary.copied, 2);
    assert_eq!(std::fs::read(&existing).unwrap(), b"the user's own file");
    assert_eq!(std::fs::read(library.path().join("Band/Record/01 Song A (2).mp3")).unwrap(), SONG_A);

    let direct = bootleg_plugin_ipod::copy::copy_verified(&ipod_dir.path().join("iPod_Control/Music/F00/AAAA.mp3"), &existing);
    assert_eq!(direct.unwrap_err().code, "destination-exists");
}

#[test]
fn tracks_the_page_chose_to_skip_are_not_copied() {
    let ipod_dir = TempDir::new("ipod");
    let library = TempDir::new("library");
    make_ipod(ipod_dir.path());
    let ipod = device::open(ipod_dir.path()).unwrap();
    let options = plan::Options { destination: library.path().to_path_buf(), skip_track_ids: [1].into(), ..Default::default() };
    let plan = plan::plan(&ipod, &options);
    assert_eq!(plan.copies.len(), 1);
    assert!(plan.skipped.iter().any(|s| s.track_id == 1 && format!("{:?}", s.reason) == "AlreadyInLibrary"));
}

#[test]
fn the_import_stops_when_the_ipod_stops_answering() {
    let ipod_dir = TempDir::new("ipod");
    let library = TempDir::new("library");
    let many: Vec<FixtureTrack> = (1..=6).map(|n| FixtureTrack::new(n, &format!("Song {n}"), &format!(":iPod_Control:Music:F00:S{n:03}.mp3"))).collect();
    let locations: Vec<String> = many.iter().map(|t| t.location.clone()).collect();
    let files: Vec<(&str, &[u8])> = locations.iter().map(|l| (l.as_str(), SONG_A)).collect();
    fake_ipod(ipod_dir.path(), &many, &files, None);
    let ipod = device::open(ipod_dir.path()).unwrap();
    let plan = plan::plan(&ipod, &plan::Options { destination: library.path().to_path_buf(), ..Default::default() });
    assert_eq!(plan.copies.len(), 6);
    // The iPod goes away after planning: its files can no longer be read.
    std::fs::remove_dir_all(ipod_dir.path().join("iPod_Control/Music")).unwrap();

    let (summary, results) = no_hooks_run(&plan);
    assert!(summary.device_stopped);
    assert_eq!(summary.failed, import::MAX_CONSECUTIVE_SOURCE_ERRORS);
    assert_eq!(summary.not_attempted, 6 - import::MAX_CONSECUTIVE_SOURCE_ERRORS);
    assert!(results.iter().all(|r| r.error.as_ref().is_some_and(|e| e.code == "source-unreadable")));
    assert_eq!(std::fs::read_dir(library.path()).map(|d| d.count()).unwrap_or(0), 0, "no folders or temporary files left behind");
}

#[test]
fn cancel_stops_before_the_next_file() {
    let ipod_dir = TempDir::new("ipod");
    let library = TempDir::new("library");
    make_ipod(ipod_dir.path());
    let ipod = device::open(ipod_dir.path()).unwrap();
    let plan = plan::plan(&ipod, &plan::Options { destination: library.path().to_path_buf(), ..Default::default() });
    let mut progress = |_: f64, _: &str| {};
    let mut emit = |_: &import::TrackResult| {};
    let cancelled = || true;
    let summary = import::run(&plan, &mut import::Hooks { progress: &mut progress, emit: &mut emit, cancelled: &cancelled });
    assert!(summary.cancelled);
    assert_eq!(summary.copied, 0);
    assert_eq!(summary.not_attempted, 2);
}

#[test]
fn not_an_ipod_and_newer_ipods_are_told_apart() {
    let plain = TempDir::new("plain");
    assert_eq!(device::open(plain.path()).unwrap_err().code, "not-an-ipod");
    let touch = TempDir::new("touch");
    std::fs::create_dir_all(touch.path().join("iTunes_Control/iTunes")).unwrap();
    assert_eq!(device::open(touch.path()).unwrap_err().code, "ios-device");
    let nano5 = TempDir::new("nano5");
    std::fs::create_dir_all(nano5.path().join("iPod_Control/iTunes")).unwrap();
    std::fs::write(nano5.path().join("iPod_Control/iTunes/iTunesCDB"), b"compressed").unwrap();
    assert_eq!(device::open(nano5.path()).unwrap_err().code, "compressed-database");
}

#[test]
fn a_play_counts_file_is_folded_in_when_present() {
    let ipod_dir = TempDir::new("ipod");
    make_ipod(ipod_dir.path());
    let counts = play_counts(&[(5, 0, 0, 0), (0, 0, 0, 0), (0, 0, 0, 0), (0, 0, 0, 0), (0, 0, 0, 0)]);
    std::fs::write(ipod_dir.path().join("iPod_Control/iTunes/Play Counts"), counts).unwrap();
    let ipod = device::open(ipod_dir.path()).unwrap();
    assert_eq!(ipod.play_counts_applied, 1);
    assert_eq!(ipod.database.tracks[0].play_count, 5);
    std::fs::write(ipod_dir.path().join("iPod_Control/iTunes/Play Counts"), b"garbage").unwrap();
    let ipod = device::open(ipod_dir.path()).unwrap();
    assert_eq!(ipod.warnings, vec!["play-counts-unreadable".to_string()], "a damaged file is a warning, not a failure");
}
