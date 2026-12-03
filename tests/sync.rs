//! End-to-end checks of device format 1 on a temporary "volume". The theme of most of them: files bootleg
//! did not write are never touched.
use bootleg_sync::apply::{apply, Transcoder};
use bootleg_sync::config::{Mode, Size};
use bootleg_sync::disk::Disk;
use bootleg_sync::manifest::Kind;
use bootleg_sync::plan::{plan, Item, Op, PlanOptions, PlaylistSpec, Skip};
use bootleg_sync::{journal, outbox, players, Device, Error};
use std::fs;
use std::path::{Path, PathBuf};

const BIG: Disk = Disk { free: 1 << 40, total: 1 << 41, fat32: false };

struct Fixture {
    _tmp: tempfile::TempDir,
    vol: PathBuf,
    lib: PathBuf,
}

fn fixture() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let vol = tmp.path().join("vol");
    let lib = tmp.path().join("lib");
    fs::create_dir_all(&vol).unwrap();
    fs::create_dir_all(&lib).unwrap();
    Fixture { _tmp: tmp, vol, lib }
}

impl Fixture {
    fn track(&self, rel: &str, bytes: &[u8]) -> Item {
        let src = self.lib.join(rel);
        fs::create_dir_all(src.parent().unwrap()).unwrap();
        fs::write(&src, bytes).unwrap();
        Item {
            track: format!("file:{rel}"),
            src,
            rel: rel.into(),
            size: bytes.len() as u64,
            src_fp: format!("{}:{}", bytes.len(), bytes.first().copied().unwrap_or(0)),
            codec: rel.rsplit('.').next().unwrap().to_lowercase(),
            range: None,
        }
    }
    fn file(&self, rel: &str) -> PathBuf {
        self.vol.join(rel)
    }
    fn foreign(&self, rel: &str, bytes: &[u8]) {
        let p = self.file(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, bytes).unwrap();
    }
}

fn sync(dev: &mut Device, items: &[Item], pls: &[PlaylistSpec]) -> bootleg_sync::plan::Plan {
    let p = plan(dev, items, pls, &BIG, &PlanOptions::default()).unwrap();
    let r = apply(dev, &p, &mut (), None).unwrap();
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    p
}

#[test]
fn pairing_writes_only_the_marker() {
    let f = fixture();
    f.foreign("Music/mine.mp3", b"user's");
    assert!(matches!(Device::open(&f.vol), Err(Error::NotPaired)));
    let d = Device::init(&f.vol, "Card", "generic", Mode::Add, "Music/bootleg").unwrap();
    assert!(Device::is_paired(&f.vol));
    assert!(matches!(Device::init(&f.vol, "x", "generic", Mode::Add, ""), Err(Error::AlreadyPaired)));
    let again = Device::open(&f.vol).unwrap();
    assert_eq!(again.config.id, d.config.id);
    assert_eq!(fs::read(f.file("Music/mine.mp3")).unwrap(), b"user's");
    let names: Vec<_> = fs::read_dir(&f.vol).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
    assert_eq!(names.len(), 2, "{names:?}"); // .bootleg and Music
}

#[test]
fn add_mode_copies_once_and_never_deletes() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "Music/bootleg").unwrap();
    let a = f.track("Low/Album/01 A.flac", b"aaaa");
    let b = f.track("Low/Album/02 B.mp3", b"bbbbbb");
    sync(&mut dev, &[a.clone(), b.clone()], &[]);
    assert_eq!(fs::read(f.file("Music/bootleg/Low/Album/01 A.flac")).unwrap(), b"aaaa");
    let second = plan(&dev, &[a.clone(), b.clone()], &[], &BIG, &PlanOptions::default()).unwrap();
    assert!(second.is_noop());
    assert_eq!(second.unchanged, 2);
    // dropped from the selection: still there in add mode
    let third = sync(&mut dev, &[a], &[]);
    assert_eq!(third.kept_unselected, 1);
    assert!(f.file("Music/bootleg/Low/Album/02 B.mp3").exists());
    let reopened = Device::open(&f.vol).unwrap();
    assert_eq!(reopened.manifest.len(), 2);
    assert!(reopened.config.last_sync.is_some());
    assert_eq!(reopened.verify().unwrap().ok, 2);
}

#[test]
fn mirror_deletes_only_its_own_files() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Mirror, "Music/bootleg").unwrap();
    let a = f.track("X/One/a.flac", b"a");
    let b = f.track("Y/Two/b.flac", b"b");
    let c = f.track("X/One/c.flac", b"c");
    sync(&mut dev, &[a.clone(), b, c], &[]);
    f.foreign("Music/bootleg/X/One/cover-i-made.jpg", b"jpg");
    f.foreign("Music/bootleg/Y/Two/notes.txt", b"mine");
    fs::remove_file(f.file("Music/bootleg/Y/Two/notes.txt")).unwrap(); // leaves Y/Two empty but for bootleg's file
    let p = sync(&mut dev, &[a], &[]);
    assert_eq!(p.ops.iter().filter(|o| matches!(o, Op::Delete { .. })).count(), 2);
    assert!(!f.file("Music/bootleg/X/One/c.flac").exists());
    assert!(f.file("Music/bootleg/X/One/cover-i-made.jpg").exists(), "foreign file kept");
    assert!(f.file("Music/bootleg/X/One").is_dir(), "folder with a foreign file kept");
    assert!(!f.file("Music/bootleg/Y").exists(), "emptied folders pruned");
    assert!(f.file("Music/bootleg").is_dir(), "managed root itself is never pruned");
}

#[test]
fn foreign_file_at_the_wanted_path_is_left_alone() {
    let f = fixture();
    f.foreign("Music/bootleg/Low/Album/01 A.flac", b"the user's own copy");
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Mirror, "Music/bootleg").unwrap();
    let a = f.track("Low/Album/01 A.flac", b"bootleg's");
    let p = sync(&mut dev, &[a], &[]);
    assert_eq!(p.renamed.len(), 1);
    assert_eq!(fs::read(f.file("Music/bootleg/Low/Album/01 A.flac")).unwrap(), b"the user's own copy");
    assert_eq!(fs::read(f.file("Music/bootleg/Low/Album/01 A (bootleg).flac")).unwrap(), b"bootleg's");
    // and mirroring an empty selection deletes only bootleg's copy
    sync(&mut dev, &[], &[]);
    assert!(f.file("Music/bootleg/Low/Album/01 A.flac").exists());
    assert!(!f.file("Music/bootleg/Low/Album/01 A (bootleg).flac").exists());
}

#[test]
fn changed_source_replaces_in_place() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "").unwrap();
    let a = f.track("A/x.flac", b"v1");
    sync(&mut dev, &[a], &[]);
    let a2 = f.track("A/x.flac", b"version two");
    let p = sync(&mut dev, &[a2], &[]);
    assert!(matches!(&p.ops[..], [Op::Copy { replaces: true, .. }]));
    assert_eq!(fs::read(f.file("A/x.flac")).unwrap(), b"version two");
    assert_eq!(dev.manifest.len(), 1);
}

#[test]
fn hand_built_plan_cannot_touch_foreign_files() {
    let f = fixture();
    f.foreign("Music/keep.mp3", b"keep");
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Mirror, "Music").unwrap();
    let mut p = plan(&dev, &[], &[], &BIG, &PlanOptions::default()).unwrap();
    p.ops.push(Op::Delete { path: "Music/keep.mp3".into(), size: 4 });
    assert!(matches!(apply(&mut dev, &p, &mut (), None), Err(Error::Refused(_))));
    let it = f.track("keep.mp3", b"overwrite!");
    p.ops = vec![Op::Copy { track: it.track, src: it.src, range: None, dest: "Music/keep.mp3".into(), size: 10, src_fp: "x".into(), transcode: None, replaces: false }];
    assert!(matches!(apply(&mut dev, &p, &mut (), None), Err(Error::Refused(_))));
    assert_eq!(fs::read(f.file("Music/keep.mp3")).unwrap(), b"keep");
}

#[test]
fn space_budget_fill_and_mirror() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Fill, "M").unwrap();
    dev.config.fill.keep_free = Some(Size::Text("100B".into()));
    let items: Vec<Item> = (0..5).map(|i| f.track(&format!("t{i}.flac"), &[b'x'; 40])).collect();
    let disk = Disk { free: 230, total: 1000, fat32: false }; // 130 usable → 3 tracks
    let p = plan(&dev, &items, &[], &disk, &PlanOptions::default()).unwrap();
    assert_eq!(p.ops.len(), 3);
    assert_eq!(p.skipped.iter().filter(|s| s.1 == Skip::NoSpace).count(), 2);
    apply(&mut dev, &p, &mut (), None).unwrap();
    // rotate: a new selection frees the old tracks first
    let next: Vec<Item> = (5..8).map(|i| f.track(&format!("t{i}.flac"), &[b'y'; 40])).collect();
    let p2 = plan(&dev, &next, &[], &Disk { free: 110, ..disk }, &PlanOptions::default()).unwrap();
    assert_eq!(p2.ops.iter().filter(|o| matches!(o, Op::Copy { .. })).count(), 3, "{:?}", p2.skipped);
    // max_use caps it too
    dev.config.fill.keep_free = None;
    dev.config.fill.max_use = Some(50);
    let p3 = plan(&dev, &next, &[], &Disk { free: 600, total: 1000, fat32: false }, &PlanOptions::default()).unwrap();
    // used 400 → cap 500 → 100 + 120 freed = 220 → all 3
    assert!(p3.skipped.is_empty());
    // mirror refuses to start when short
    dev.config.mode = Mode::Mirror;
    let p4 = plan(&dev, &next, &[], &Disk { free: 0, total: 1000, fat32: false }, &PlanOptions::default()).unwrap();
    assert!(p4.short_by.is_some());
    assert!(matches!(apply(&mut dev, &p4, &mut (), None), Err(Error::Refused(_))));
}

#[test]
fn fat32_and_codecs() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "").unwrap();
    dev.config.profile.codecs = vec!["mp3".into()];
    let mut huge = f.track("big.mp3", b"x");
    huge.size = 5 << 30;
    let flac = f.track("lossless.flac", b"flacdata");
    let p = plan(&dev, &[huge.clone(), flac.clone()], &[], &Disk { fat32: true, ..BIG }, &PlanOptions::default()).unwrap();
    assert_eq!(p.skipped, vec![(huge.track.clone(), Skip::TooBigForFat32), (flac.track.clone(), Skip::NeedsTranscode)]);

    struct Fake;
    impl Transcoder for Fake {
        fn transcode(&self, src: &Path, dest: &Path, target: &str) -> Result<(), String> {
            let mut b = fs::read(src).map_err(|e| e.to_string())?;
            b.extend_from_slice(target.as_bytes());
            fs::write(dest, b).map_err(|e| e.to_string())
        }
    }
    let p = plan(&dev, &[flac], &[], &BIG, &PlanOptions { can_transcode: true }).unwrap();
    let r = apply(&mut dev, &p, &mut (), Some(&Fake)).unwrap();
    assert_eq!(r.transcoded, 1);
    assert_eq!(fs::read(f.file("lossless.mp3")).unwrap(), b"flacdatamp3-v0");
}

#[test]
fn playlists_point_at_where_tracks_landed() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Mirror, "Music/bootleg").unwrap();
    f.foreign("Music/bootleg/A/1.flac", b"foreign");
    let a = f.track("A/1.flac", b"a");
    let b = f.track("B/2.flac", b"b");
    let pl = PlaylistSpec { name: "Road: Night".into(), tracks: vec![b.track.clone(), a.track.clone(), "file:missing".into()] };
    sync(&mut dev, &[a.clone(), b.clone()], &[pl]);
    let text = fs::read_to_string(f.file("Music/bootleg/Playlists/Road_ Night.m3u8")).unwrap();
    assert_eq!(text, "#EXTM3U\n../B/2.flac\n../A/1 (bootleg).flac\n");
    assert_eq!(dev.manifest.iter().filter(|e| e.kind == Kind::Playlist).count(), 1);
    // unchanged playlist → no op; dropped playlist → deleted in mirror mode
    let same = PlaylistSpec { name: "Road: Night".into(), tracks: vec![b.track.clone(), a.track.clone()] };
    assert!(plan(&dev, &[a.clone(), b.clone()], &[same], &BIG, &PlanOptions::default()).unwrap().is_noop());
    sync(&mut dev, &[a, b], &[]);
    assert!(!f.file("Music/bootleg/Playlists/Road_ Night.m3u8").exists());
}

#[test]
fn interrupted_sync_is_recovered_on_open() {
    let f = fixture();
    let dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "").unwrap();
    // a sync that wrote one file, left a half-written one, and never recorded either
    f.foreign("done.flac", b"finished");
    f.foreign("half.flac.bootleg-tmp", b"hal");
    let intents = [
        journal::Intent { op: "copy".into(), path: "done.flac".into(), track: Some("t:done".into()), src: Some("1".into()), kind: Some(Kind::Track) },
        journal::Intent { op: "copy".into(), path: "half.flac".into(), track: Some("t:half".into()), src: Some("2".into()), kind: Some(Kind::Track) },
    ];
    journal::begin(&dev, &intents).unwrap();
    drop(dev);
    let dev = Device::open(&f.vol).unwrap();
    let r = dev.recovered.clone().unwrap();
    assert_eq!(r.adopted, vec!["done.flac"]);
    assert_eq!(r.temps_removed, 1);
    assert_eq!(dev.track_for("done.flac"), Some("t:done"));
    assert!(!f.file("half.flac.bootleg-tmp").exists());
    assert!(!journal::path(&dev).exists());
}

#[test]
fn newer_device_format_is_refused() {
    let f = fixture();
    fs::create_dir_all(f.vol.join(".bootleg")).unwrap();
    fs::write(f.vol.join(".bootleg/device.toml"), "format = 2\nid = \"x\"\n").unwrap();
    assert!(matches!(Device::open(&f.vol), Err(Error::NewerFormat(2))));
}

#[test]
fn outbox_and_players_round_trip() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "pod", Mode::Add, "").unwrap();
    let a = f.track("A/x.flac", b"a");
    sync(&mut dev, &[a.clone()], &[]);
    let mut ob = outbox::Outbox::new(&f.vol, "pod-123");
    ob.append(&outbox::Event::for_file(&dev, "A/x.flac", "play", serde_json::json!({"seconds": 12, "complete": false}))).unwrap();
    ob.append(&outbox::Event::for_file(&dev, "Other/y.mp3", "rating", serde_json::json!({"stars": 4.5}))).unwrap();
    let files = outbox::read_all(&f.vol).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].events[0].track, a.track);
    assert_eq!(files[0].events[1].track, "file:Other/y.mp3");
    assert_eq!(files[0].events[1].data["stars"], 4.5);
    outbox::ack(&files[0]).unwrap();
    assert!(outbox::read_all(&f.vol).unwrap().is_empty());

    // the files a reader was handed are acked by what it read: a play written after the read is kept
    ob.append(&outbox::Event::for_file(&dev, "A/x.flac", "play", serde_json::json!({"seconds": 1}))).unwrap();
    let read = outbox::read_all(&f.vol).unwrap();
    ob.append(&outbox::Event::for_file(&dev, "A/x.flac", "skip", serde_json::json!({"seconds": 2}))).unwrap();
    outbox::ack(&read[0]).unwrap();
    let left = outbox::read_all(&f.vol).unwrap();
    assert_eq!(left.len(), 1, "the newer event stays");
    assert_eq!(left[0].events.len(), 1);
    assert_eq!(left[0].events[0].kind, "skip");
    // and the writer keeps writing to the same file after its acked part was cut away
    ob.append(&outbox::Event::for_file(&dev, "A/x.flac", "play", serde_json::json!({"seconds": 3}))).unwrap();
    let left = outbox::read_all(&f.vol).unwrap();
    assert_eq!(left.iter().map(|f| f.events.len()).sum::<usize>(), 2);
    for f in &left { outbox::ack(f).unwrap(); }
    assert!(outbox::read_all(&f.vol).unwrap().is_empty());

    // a sealing read: the next event goes to a new file, so the file handed out never changes
    ob.append(&outbox::Event::for_file(&dev, "A/x.flac", "play", serde_json::json!({"seconds": 4}))).unwrap();
    let sealed = outbox::read_all_sealing(&f.vol).unwrap();
    assert_eq!(sealed.len(), 1);
    ob.append(&outbox::Event::for_file(&dev, "A/x.flac", "play", serde_json::json!({"seconds": 5}))).unwrap();
    assert_ne!(ob.path(), sealed[0].path.as_path(), "a new file after the seal");
    assert_eq!(std::fs::metadata(&sealed[0].path).unwrap().len(), sealed[0].size, "the sealed file did not grow");
    outbox::ack(&sealed[0]).unwrap();
    let left = outbox::read_all(&f.vol).unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].events[0].data["seconds"], 5);
    outbox::ack(&left[0]).unwrap();

    let rec = players::PlayerRecord { id: "pod-123".into(), name: "R36S".into(), model: "Anbernic R36S".into(), app: "bootleg-pod 0.0.1".into(), last_seen: 0, network: false, public_key: None, plays: vec![], extra: Default::default() };
    players::touch(&f.vol, &rec).unwrap();
    let list = players::list(&f.vol);
    assert_eq!(list.len(), 1);
    assert!(list[0].last_seen > 0);
}

#[test]
fn copies_a_byte_range_out_of_a_package() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "Music").unwrap();
    // a fake package: 7 bytes of header, the 5-byte "audio" entry, then a trailer
    let pkg = f.lib.join("song.bstem");
    fs::write(&pkg, b"HEADER!audioTRAILER").unwrap();
    let it = Item { track: "pkg:song".into(), src: pkg.clone(), rel: "Stem sets/song/mix.flac".into(), size: 5, src_fp: "19:1@7+5".into(), codec: "flac".into(), range: Some((7, 5)) };
    let p = plan(&dev, &[it.clone()], &[], &BIG, &PlanOptions { can_transcode: true }).unwrap();
    let r = apply(&mut dev, &p, &mut (), None).unwrap();
    assert_eq!(r.copied, 1, "{:?}", r.failed);
    assert_eq!(fs::read(f.file("Music/Stem sets/song/mix.flac")).unwrap(), b"audio");
    assert!(dev.verify().unwrap().changed.is_empty());

    // a range past the end of the file fails that one copy, and nothing half-written is left
    let short = Item { track: "pkg:short".into(), rel: "Stem sets/short/mix.flac".into(), range: Some((15, 50)), size: 50, src_fp: "x".into(), ..it.clone() };
    let p = plan(&dev, &[short], &[], &BIG, &PlanOptions::default()).unwrap();
    let r = apply(&mut dev, &p, &mut (), None).unwrap();
    assert_eq!((r.copied, r.failed.len()), (0, 1));
    assert!(!f.file("Music/Stem sets/short/mix.flac").exists());

    // a ranged source the player can't play is skipped, not handed to a transcoder (which needs a whole file)
    let wav = Item { track: "pkg:wav".into(), rel: "Stem sets/w/mix.caf".into(), codec: "caf".into(), ..it };
    let p = plan(&dev, &[wav], &[], &BIG, &PlanOptions { can_transcode: true }).unwrap();
    assert!(matches!(p.skipped.as_slice(), [(_, Skip::NeedsTranscode)]), "{:?}", p.skipped);
}

#[test]
fn a_playlist_with_nothing_on_the_card_is_not_written() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "Music").unwrap();
    // its tracks are on a server: the desktop sends the playlist but no files for them
    let pl = PlaylistSpec { name: "TestPlaylist".into(), tracks: vec!["file:subsonic:a/1#".into(), "file:subsonic:a/2#".into()] };
    let p = plan(&dev, &[], &[pl], &BIG, &PlanOptions::default()).unwrap();
    assert!(p.ops.is_empty(), "{:?}", p.ops);
    assert!(matches!(p.skipped.as_slice(), [(k, Skip::EmptyPlaylist)] if k == "playlist:TestPlaylist"), "{:?}", p.skipped);
    apply(&mut dev, &p, &mut (), None).unwrap();
    assert!(!f.file("Music/Playlists/TestPlaylist.m3u8").exists());
}

#[test]
fn read_back_hash_matches_what_was_written() {
    let f = fixture();
    let p = f.lib.join("x.bin");
    let data: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();
    fs::write(&p, &data).unwrap();
    let (n, h) = bootleg_sync::apply::read_back_hash(&p).unwrap();
    assert_eq!(n, data.len() as u64);
    assert_eq!((n, h), bootleg_sync::hash_file(&p).unwrap());
}

/// A sync is planned against the volume's free space, so every OS bootleg runs on must report it (Windows did not
/// until 2026-11-30, and no sync could be planned there).
#[test]
fn free_space_is_known_on_every_os() {
    let f = fixture();
    let d = bootleg_sync::disk::info(&f.vol).unwrap();
    assert!(d.total > 0 && d.free > 0 && d.free <= d.total, "{d:?}");
    // the test volume is wherever the temp folder is, never a FAT card
    assert!(!d.fat32);
}

/// Opening the device while a sync runs (a page refresh, a settings change, the computer asking over Wi-Fi) must not
/// "recover" the running sync: that deleted its temporary copies and ended its journal (2026-11-28).
#[test]
fn opening_during_a_sync_leaves_it_alone() {
    struct Peek { vol: PathBuf, seen: usize }
    impl bootleg_sync::apply::Progress for Peek {
        fn step(&mut self, _done: usize, _total: usize, what: &str) {
            if !what.starts_with("copy") { return }
            let d = Device::open(&self.vol).unwrap();
            assert!(d.recovered.is_none(), "a running sync was treated as interrupted: {:?}", d.recovered);
            assert!(self.vol.join(".bootleg/journal.jsonl").exists(), "the running sync's journal was ended");
            self.seen += 1;
        }
    }
    let t = fixture();
    let mut dev = Device::init(&t.vol, "Card", "test", Mode::Add, "Music").unwrap();
    let items = [t.track("A/1.flac", &[1; 3000]), t.track("A/2.flac", &[2; 3000]), t.track("A/3.flac", &[3; 3000])];
    let p = plan(&dev, &items, &[], &BIG, &PlanOptions::default()).unwrap();
    let mut peek = Peek { vol: t.vol.clone(), seen: 0 };
    let r = apply(&mut dev, &p, &mut peek, None).unwrap();
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!((peek.seen, r.copied), (3, 3));
    // and a second sync on the same device while one runs is refused
    struct Again { vol: PathBuf, refused: bool }
    impl bootleg_sync::apply::Progress for Again {
        fn step(&mut self, _: usize, _: usize, _: &str) {
            if self.refused { return }
            let mut d = Device::open(&self.vol).unwrap();
            let empty = plan(&d, &[], &[], &BIG, &PlanOptions::default()).unwrap();
            self.refused = matches!(apply(&mut d, &empty, &mut (), None), Err(Error::Refused(_)));
        }
    }
    let more = [t.track("A/4.flac", &[4; 3000])];
    let p = plan(&dev, &more, &[], &BIG, &PlanOptions::default()).unwrap();
    let mut again = Again { vol: t.vol.clone(), refused: false };
    apply(&mut dev, &p, &mut again, None).unwrap();
    assert!(again.refused);
}

/// macOS `._` companions (owner amendment to the manifest rule, 2026-11-28): only AppleDouble companions of bootleg's
/// own files and of folders below the managed folder are removed; a user's files, even named `._…`, are never touched.
#[test]
fn removes_only_appledouble_companions_of_its_own_files() {
    const AD: &[u8] = &[0x00, 0x05, 0x16, 0x07, 0, 2, 0, 0, 1, 2, 3];
    let t = fixture();
    let mut dev = Device::init(&t.vol, "Speaker", "generic", Mode::Add, "Music").unwrap();
    sync(&mut dev, &[t.track("A/Album/01 a.mp3", &[1; 500]), t.track("A/Album/02 b.mp3", &[2; 500])], &[]);
    let put = |rel: &str, bytes: &[u8]| { let p = t.vol.join(rel); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, bytes).unwrap(); };
    put("Music/A/Album/._01 a.mp3", AD);                 // bootleg's file: goes
    put("Music/A/._Album", AD);                          // a folder below the managed folder: goes
    put("Music/._A", AD);                                // likewise
    put("._Music", AD);                                  // the managed folder itself (may be the user's): stays
    put("Music/A/Album/._02 b.mp3", b"not appledouble"); // named like one, but not one: stays
    put("Music/A/Album/mine.mp3", b"user");              // the user's file ...
    put("Music/A/Album/._mine.mp3", AD);                 // ... and its companion: both stay
    put("Other/._x.mp3", AD);                            // outside: stays
    let p = plan(&dev, &[t.track("A/Album/01 a.mp3", &[1; 500]), t.track("A/Album/02 b.mp3", &[2; 500])], &[], &BIG, &PlanOptions::default()).unwrap();
    let r = apply(&mut dev, &p, &mut (), None).unwrap();
    assert_eq!(r.companions_removed, 3);
    for gone in ["Music/A/Album/._01 a.mp3", "Music/A/._Album", "Music/._A"] { assert!(!t.vol.join(gone).exists(), "{gone} should be removed"); }
    for kept in ["._Music", "Music/A/Album/._02 b.mp3", "Music/A/Album/mine.mp3", "Music/A/Album/._mine.mp3", "Other/._x.mp3"] { assert!(t.vol.join(kept).exists(), "{kept} must stay"); }
    // a track bootleg removes takes its companion with it
    put("Music/A/Album/._01 a.mp3", AD);
    let mut dev = Device::open(&t.vol).unwrap(); dev.config.mode = Mode::Mirror;
    let p = plan(&dev, &[t.track("A/Album/02 b.mp3", &[2; 500])], &[], &BIG, &PlanOptions::default()).unwrap();
    apply(&mut dev, &p, &mut (), None).unwrap();
    assert!(!t.vol.join("Music/A/Album/01 a.mp3").exists() && !t.vol.join("Music/A/Album/._01 a.mp3").exists());
    assert!(t.vol.join("Music/A/Album/._mine.mp3").exists());
}

/// A player that plays only MP3 still gets an album's cover image and other side files, unconverted; only audio it
/// can't play is converted (with a transcoder) or skipped (without one).
#[test]
fn side_files_are_copied_as_they_are() {
    let t = fixture();
    let mut dev = Device::init(&t.vol, "Speaker", "generic", Mode::Add, "Music").unwrap();
    dev.config.profile.codecs = vec!["mp3".into()];
    let items = [t.track("A/Album/01 a.mp3", &[1; 300]), t.track("A/Album/cover.jpg", &[9; 50]), t.track("A/Album/02 b.flac", &[2; 300])];
    let p = plan(&dev, &items, &[], &BIG, &PlanOptions::default()).unwrap();
    assert!(p.skipped.iter().any(|(k, why)| k.ends_with("02 b.flac") && *why == Skip::NeedsTranscode));
    let r = apply(&mut dev, &p, &mut (), None).unwrap();
    assert_eq!(r.copied, 2);
    assert!(t.file("Music/A/Album/cover.jpg").is_file());
    // with a transcoder the FLAC is converted, the cover still copied as is
    struct Fake;
    impl Transcoder for Fake { fn transcode(&self, _: &Path, dest: &Path, target: &str) -> Result<(), String> { assert_eq!(target, "mp3-v0"); fs::write(dest, b"ID3 fake mp3").map_err(|e| e.to_string()) } }
    let p = plan(&dev, &items, &[], &BIG, &PlanOptions { can_transcode: true }).unwrap();
    let r = apply(&mut dev, &p, &mut (), Some(&Fake)).unwrap();
    assert_eq!((r.transcoded, r.failed.len()), (1, 0), "{:?}", r.failed);
    assert!(t.file("Music/A/Album/02 b.mp3").is_file());
}

/// The manifest, the journal and a plan are all that decide what is deleted or written; a path in any of them that
/// leaves the volume is never honored.
#[test]
fn paths_that_leave_the_volume_are_never_honored() {
    let f = fixture();
    let dev = Device::init(&f.vol, "Card", "generic", Mode::Mirror, "Music").unwrap();
    let outside = f.vol.parent().unwrap().join("outside.txt");
    let outside_tmp = f.vol.parent().unwrap().join("other.bootleg-tmp");
    fs::write(&outside, b"not on the card").unwrap();
    fs::write(&outside_tmp, b"not on the card either").unwrap();
    fs::write(dev.meta_dir().join("manifest.jsonl"), format!("{{\"format\":1,\"device\":\"{}\"}}\n{{\"path\":\"../outside.txt\",\"size\":15,\"sha256\":\"x\",\"kind\":\"track\",\"track\":\"t:gone\"}}\n", dev.config.id)).unwrap();
    fs::write(journal::path(&dev), "{\"op\":\"copy\",\"path\":\"../other\"}\n").unwrap();
    let mut dev = Device::open(&f.vol).unwrap();
    assert!(dev.manifest.is_empty(), "the entry is ignored");
    sync(&mut dev, &[], &[]);
    assert!(outside.exists() && outside_tmp.exists());
    let it = f.track("x.mp3", b"x");
    let mut p = plan(&dev, &[], &[], &BIG, &PlanOptions::default()).unwrap();
    p.ops = vec![Op::Copy { track: it.track, src: it.src, range: None, dest: "../escaped.mp3".into(), size: 1, src_fp: "x".into(), transcode: None, replaces: false }];
    assert!(matches!(apply(&mut dev, &p, &mut (), None), Err(Error::Refused(_))));
    assert!(!f.vol.parent().unwrap().join("escaped.mp3").exists());
}

/// An old copy in another format goes only once its replacement is written; a failed conversion must not leave
/// the track gone from the card.
#[test]
fn a_failed_conversion_keeps_the_old_copy() {
    struct Fails;
    impl Transcoder for Fails {
        fn transcode(&self, _: &Path, _: &Path, _: &str) -> Result<(), String> { Err("no".into()) }
    }
    for mode in [Mode::Add, Mode::Mirror] {
        let f = fixture();
        let mut dev = Device::init(&f.vol, "Card", "generic", mode, "Music").unwrap();
        let a = f.track("A/x.flac", b"flac");
        sync(&mut dev, &[a.clone()], &[]);
        dev.config.profile.codecs = vec!["mp3".into()];
        let changed = Item { src_fp: "changed".into(), ..a };
        let p = plan(&dev, &[changed], &[], &BIG, &PlanOptions { can_transcode: true }).unwrap();
        assert_eq!(p.ops.len(), 2, "{:?}", p.ops);
        let r = apply(&mut dev, &p, &mut (), Some(&Fails)).unwrap();
        assert_eq!((r.failed.len(), r.deleted), (1, 0));
        assert_eq!(fs::read(f.file("Music/A/x.flac")).unwrap(), b"flac");
        assert!(Device::open(&f.vol).unwrap().manifest.contains("Music/A/x.flac"));
    }
}

/// A power loss can leave bytes that aren't text; that costs the damaged lines, not the whole medium.
#[test]
fn a_damaged_manifest_or_journal_still_opens() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "Music").unwrap();
    sync(&mut dev, &[f.track("A/1.flac", b"1")], &[]);
    let m = dev.meta_dir().join("manifest.jsonl");
    let mut bytes = fs::read(&m).unwrap();
    bytes.extend_from_slice(b"\xff\xfe\x00garbage\n");
    fs::write(&m, bytes).unwrap();
    fs::write(journal::path(&dev), b"\xff\xfe\n{\"op\":\"delete\",\"path\":\"Music/A/9.flac\"}\n").unwrap();
    let d = Device::open(&f.vol).unwrap();
    assert_eq!(d.manifest.len(), 1);
    assert!(!journal::path(&d).exists());
}

#[test]
fn playlist_names_neither_nest_nor_collide() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Mirror, "Music").unwrap();
    let a = f.track("A/1.flac", b"a");
    let b = f.track("B/2.flac", b"b");
    let lists = [
        PlaylistSpec { name: "AC/DC".into(), tracks: vec![a.track.clone()] },
        PlaylistSpec { name: "Mix".into(), tracks: vec![a.track.clone()] },
        PlaylistSpec { name: "mix".into(), tracks: vec![b.track.clone()] },
    ];
    sync(&mut dev, &[a.clone(), b.clone()], &lists);
    let read = |p: &str| fs::read_to_string(f.file(p)).unwrap();
    assert_eq!(read("Music/Playlists/AC_DC.m3u8"), "#EXTM3U\n../A/1.flac\n");
    assert_eq!(read("Music/Playlists/Mix.m3u8"), "#EXTM3U\n../A/1.flac\n");
    assert_eq!(read("Music/Playlists/mix (bootleg).m3u8"), "#EXTM3U\n../B/2.flac\n");
    assert!(plan(&dev, &[a, b], &lists, &BIG, &PlanOptions::default()).unwrap().is_noop(), "stable on the next sync");
}

/// A playlist rewritten just before the card was pulled: the manifest must take the new content.
#[test]
fn an_interrupted_playlist_rewrite_is_recorded() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Add, "Music").unwrap();
    let a = f.track("A/1.flac", b"a");
    sync(&mut dev, &[a.clone()], &[PlaylistSpec { name: "P".into(), tracks: vec![a.track.clone()] }]);
    fs::write(f.file("Music/Playlists/P.m3u8"), b"#EXTM3U\nnew content\n").unwrap();
    journal::begin(&dev, &[journal::Intent { op: "copy".into(), path: "Music/Playlists/P.m3u8".into(), track: None, src: None, kind: Some(Kind::Playlist) }]).unwrap();
    let d = Device::open(&f.vol).unwrap();
    assert_eq!(d.recovered.as_ref().unwrap().adopted.len(), 1);
    assert!(d.verify().unwrap().changed.is_empty());
}

/// A card swapped under the same mount point between planning and syncing must not be touched with the other
/// card's manifest.
#[test]
fn a_swapped_card_is_refused() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "generic", Mode::Mirror, "Music").unwrap();
    sync(&mut dev, &[f.track("A/1.flac", b"a")], &[]);
    let p = plan(&dev, &[], &[], &BIG, &PlanOptions::default()).unwrap();
    // the other card: another id, and the user's own file where the first card had bootleg's
    fs::remove_dir_all(f.file(".bootleg")).unwrap();
    Device::init(&f.vol, "Other", "generic", Mode::Add, "Music").unwrap();
    fs::write(f.file("Music/A/1.flac"), b"the user's").unwrap();
    assert!(matches!(apply(&mut dev, &p, &mut (), None), Err(Error::Refused(_))));
    assert_eq!(fs::read(f.file("Music/A/1.flac")).unwrap(), b"the user's");
    fs::remove_dir_all(f.file(".bootleg")).unwrap();
    assert!(matches!(apply(&mut dev, &p, &mut (), None), Err(Error::NotPaired)));
    assert!(!f.file(".bootleg").exists());
}

#[test]
fn only_player_records_are_listed_and_an_empty_drop_removes_nothing() {
    let f = fixture();
    let mut dev = Device::init(&f.vol, "Card", "pod", Mode::Add, "Music").unwrap();
    let rec = players::PlayerRecord { id: "pod-1".into(), ..Default::default() };
    players::touch(&f.vol, &rec).unwrap();
    // a temporary copy left by a power loss
    fs::copy(players::file_of(&f.vol, "pod-1"), f.file(".bootleg/players/pod-1.bootleg-tmp")).unwrap();
    assert_eq!(players::list(&f.vol).len(), 1);
    let sealed = bootleg_sync::sources::sealed_path(&f.vol, "pod-1", "c1");
    fs::create_dir_all(sealed.parent().unwrap()).unwrap();
    fs::write(&sealed, "x").unwrap();
    let owner = bootleg_sync::config::Owner { player: Some("pod-1".into()), name: "Pod".into(), ..Default::default() };
    bootleg_sync::owner::set_owner(&mut dev, owner, &[String::new()], None).unwrap();
    assert!(sealed.exists());
}

#[test]
fn the_tool_records_no_player_on_an_unpaired_volume() {
    let f = fixture();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_bootleg-sync")).args(["player", f.vol.to_str().unwrap(), "--id", "x"]).output().unwrap();
    assert!(!out.status.success());
    assert!(!f.file(".bootleg").exists());
}
