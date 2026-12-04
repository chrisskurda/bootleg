// The iTunesDB reader against generated databases, plus an opt-in check against a real iPod or a copy of one.
mod support;

use bootleg_plugin_ipod::itunesdb::{self, MediaKind, WallClock};
use support::*;

fn sample_tracks() -> Vec<FixtureTrack> {
    let mut first = FixtureTrack::new(10, "Café Ünïcode ♫", ":iPod_Control:Music:F00:AAAA.mp3");
    first.rating = 80;
    first.play_count = 16;
    first.last_played = MAC_EPOCH_TO_UNIX_SECONDS + 1_251_996_121;
    first.date_added = MAC_EPOCH_TO_UNIX_SECONDS + 1_200_673_000;
    first.skip_count = 3;
    first.album_artist = "Album Artist".into();
    first.year = 2008;
    let mut protected = FixtureTrack::new(11, "Bought", ":iPod_Control:Music:F01:BBBB.m4p");
    protected.file_type = *b"M4P ";
    protected.drm_user_id = 0x1234;
    let mut video = FixtureTrack::new(12, "Clip", ":iPod_Control:Music:F02:CCCC.m4v");
    video.media_type = 0x02;
    vec![first, protected, video]
}

#[test]
fn reads_tracks_and_their_text() {
    let data = database(&sample_tracks(), &[], MHIT_HEADER_LEN_RECENT);
    let db = itunesdb::read(&data).expect("reads");
    assert_eq!(db.version, 0x75);
    assert_eq!(db.tracks.len(), 3);
    let first = &db.tracks[0];
    assert_eq!(first.id, 10);
    assert_eq!(first.title, "Café Ünïcode ♫");
    assert_eq!(first.album_artist, "Album Artist");
    assert_eq!(first.location, ":iPod_Control:Music:F00:AAAA.mp3");
    assert_eq!(first.file_type, "MP3");
    assert_eq!(first.rating, 80);
    assert_eq!(first.stars(), 4.0);
    assert_eq!(first.play_count, 16);
    assert_eq!(first.skip_count, 3);
    assert_eq!(first.year, 2008);
    assert_eq!(first.media, Some(MediaKind::Audio));
    assert_eq!(first.extension(), "mp3");
}

#[test]
fn times_stay_wall_clock_until_a_time_zone_is_chosen() {
    let data = database(&sample_tracks(), &[], MHIT_HEADER_LEN_RECENT);
    let db = itunesdb::read(&data).unwrap();
    // 2009-09-03 16:42:01 on the wall clock of the computer that synced, whatever its time zone.
    assert_eq!(db.tracks[0].last_played.as_naive_unix_seconds(), Some(1_251_996_121));
    assert_eq!(WallClock(0).as_naive_unix_seconds(), None);
}

#[test]
fn ids_and_times_reach_js_without_rounding_or_epoch_math() {
    let db = itunesdb::read(&database(&sample_tracks(), &[], MHIT_HEADER_LEN_RECENT)).unwrap();
    let json = serde_json::to_value(&db.tracks[0]).unwrap();
    assert_eq!(json["lastPlayed"], 1_251_996_121, "seconds since 1970 on the wall clock");
    assert_eq!(json["skipCount"], 3);
    assert!(json["dbId"].is_string(), "a 64-bit id goes out as text");
    assert!(serde_json::to_value(&db).unwrap()["id"].is_string());
    assert_eq!(serde_json::to_value(WallClock(0)).unwrap(), serde_json::Value::Null);
}

#[test]
fn protected_and_video_tracks_are_recognized() {
    let db = itunesdb::read(&database(&sample_tracks(), &[], MHIT_HEADER_LEN_RECENT)).unwrap();
    assert!(!db.tracks[0].is_protected());
    assert!(db.tracks[1].is_protected());
    assert!(db.tracks[2].is_video());
    let mut by_extension_only = FixtureTrack::new(1, "Audible", ":iPod_Control:Music:F00:BOOK.aa");
    by_extension_only.file_type = *b"AUD ";
    let db = itunesdb::read(&database(&[by_extension_only], &[], MHIT_HEADER_LEN_RECENT)).unwrap();
    assert!(db.tracks[0].is_protected());
}

#[test]
fn an_old_short_header_leaves_newer_fields_absent() {
    let data = database(&sample_tracks(), &[], MHIT_HEADER_LEN_OLD);
    let db = itunesdb::read(&data).expect("reads an old layout");
    let first = &db.tracks[0];
    assert_eq!(first.title, "Café Ünïcode ♫");
    assert_eq!(first.play_count, 16, "the play count is inside an old header");
    assert_eq!(first.skip_count, 0, "the skip count is past an old header's end");
    assert_eq!(first.media, None);
    assert!(!db.tracks[2].is_video(), "without a media type, nothing is taken for video");
}

#[test]
fn playlists_are_read_with_the_master_list_first() {
    let data = database(&sample_tracks(), &[("Road trip", vec![12, 10])], MHIT_HEADER_LEN_RECENT);
    let db = itunesdb::read(&data).unwrap();
    assert_eq!(db.playlists.len(), 2);
    assert!(db.playlists[0].is_master);
    assert_eq!(db.playlists[0].track_ids, vec![10, 11, 12]);
    assert_eq!(db.playlists[1].name, "Road trip");
    assert_eq!(db.playlists[1].track_ids, vec![12, 10]);
}

#[test]
fn play_counts_add_plays_and_keep_the_later_date() {
    let mut db = itunesdb::read(&database(&sample_tracks(), &[], MHIT_HEADER_LEN_RECENT)).unwrap();
    let later = MAC_EPOCH_TO_UNIX_SECONDS + 1_300_000_000;
    let file = play_counts(&[(2, later, 0, 1), (0, 0, 0, 0), (0, 0, 100, 0)]);
    let entries = itunesdb::read_play_counts(&file).expect("reads");
    let changed = itunesdb::apply_play_counts(&mut db, &entries);
    assert_eq!(changed, 2);
    assert_eq!(db.tracks[0].play_count, 18);
    assert_eq!(db.tracks[0].skip_count, 4);
    assert_eq!(db.tracks[0].last_played, WallClock(later));
    assert_eq!(db.tracks[0].rating, 80, "a zero rating in the file leaves the rating alone");
    assert_eq!(db.tracks[2].rating, 100, "a rating set on the iPod replaces the database's");
}

#[test]
fn a_cut_short_database_is_an_error_never_a_crash() {
    let data = database(&sample_tracks(), &[("List", vec![10])], MHIT_HEADER_LEN_RECENT);
    for cut in 0..data.len() {
        assert!(itunesdb::read(&data[..cut]).is_err(), "cut at {cut} of {} was accepted", data.len());
    }
    let file = play_counts(&[(1, 0, 0, 0), (2, 0, 0, 0)]);
    for cut in 0..file.len() {
        assert!(itunesdb::read_play_counts(&file[..cut]).is_err(), "play counts cut at {cut} was accepted");
    }
}

#[test]
fn damaged_bytes_never_crash_the_reader() {
    let original = database(&sample_tracks(), &[("List", vec![10, 11])], MHIT_HEADER_LEN_RECENT);
    // A fixed pseudo-random sequence, so a failure can be reproduced.
    let mut state: u64 = 0x2026_1203;
    let mut next = || {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as usize
    };
    for _ in 0..5_000 {
        let mut data = original.clone();
        for _ in 0..1 + next() % 4 {
            let at = next() % data.len();
            data[at] = next() as u8;
        }
        let _ = itunesdb::read(&data);
    }
}

/// Points at a real iPod or a copy of one: `BOOTLEG_IPOD_FIXTURE=<folder> cargo test -- --ignored`. Such a copy holds
/// personal data and never goes into git.
#[test]
#[ignore = "needs BOOTLEG_IPOD_FIXTURE: a real iPod or a copy of one (personal data, never in git)"]
fn a_real_database_reads_cleanly() {
    let root = std::env::var_os("BOOTLEG_IPOD_FIXTURE").expect("set BOOTLEG_IPOD_FIXTURE");
    let ipod = bootleg_plugin_ipod::device::open(std::path::Path::new(&root)).expect("opens");
    let db = &ipod.database;
    assert!(!db.tracks.is_empty());
    for track in &db.tracks {
        assert!(track.location.starts_with(":iPod_Control:"), "track {} at {:?}", track.id, track.location);
        assert!(track.rating <= 100);
        assert!(track.date_added.0 > 0, "track {} has no date added", track.id);
    }
    let master = db.playlists.iter().filter(|p| p.is_master).count();
    assert_eq!(master, 1, "exactly one master playlist");
}
