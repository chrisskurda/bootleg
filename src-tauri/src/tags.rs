// Native tag reading (lofty) in batches, on a few threads. Same fields the page-side reader (src/lib/tags.js) produces,
// so a library of tens of thousands of files is read in seconds instead of minutes. Cover art is returned once per unique picture.
use base64::Engine;
use lofty::{config::ParseOptions, file::{AudioFile, TaggedFileExt}, prelude::*, probe::Probe, tag::ItemKey};
use serde::Serialize;
use std::{collections::HashMap, path::Path, sync::Mutex};

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tags {
    #[serde(skip_serializing_if = "Option::is_none")] pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub album_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub year: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub track: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")] pub track_total: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")] pub disc: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")] pub genre: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub bpm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub cover_key: Option<String>,
    #[serde(flatten)] pub extra: Extra,
}

/// The fields listed in src/lib/tag-extras.js.
#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Extra {
    #[serde(skip_serializing_if = "Option::is_none")] pub composer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub comment: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub lyrics: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub disc_total: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")] pub compilation: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")] pub isrc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub mb_recording_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub mb_track_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub mb_release_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub mb_release_group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub mb_artist_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub mb_album_artist_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub replay_gain_track: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub replay_gain_album: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub replay_peak_track: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub replay_peak_album: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub sample_rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")] pub bit_depth: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")] pub channels: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")] pub bitrate: Option<u32>,
}

/// "-6.48 dB" or "0.98765": the leading number.
fn number(s: Option<&str>) -> Option<f64> { s?.split_whitespace().next()?.parse::<f64>().ok().filter(|n| n.is_finite()) }

fn read_extra(tag: &lofty::tag::Tag, out: &mut Extra) {
    let text = |key: ItemKey| clean(tag.get_string(&key));
    out.composer = text(ItemKey::Composer); out.comment = text(ItemKey::Comment); out.lyrics = text(ItemKey::Lyrics);
    out.disc_total = tag.disk_total();
    out.compilation = tag.get_string(&ItemKey::FlagCompilation).filter(|v| matches!(v.trim(), "1" | "true")).map(|_| true);
    out.isrc = text(ItemKey::Isrc);
    out.mb_recording_id = text(ItemKey::MusicBrainzRecordingId); out.mb_track_id = text(ItemKey::MusicBrainzTrackId);
    out.mb_release_id = text(ItemKey::MusicBrainzReleaseId); out.mb_release_group_id = text(ItemKey::MusicBrainzReleaseGroupId);
    out.mb_artist_id = text(ItemKey::MusicBrainzArtistId); out.mb_album_artist_id = text(ItemKey::MusicBrainzReleaseArtistId);
    out.replay_gain_track = number(tag.get_string(&ItemKey::ReplayGainTrackGain)); out.replay_gain_album = number(tag.get_string(&ItemKey::ReplayGainAlbumGain));
    out.replay_peak_track = number(tag.get_string(&ItemKey::ReplayGainTrackPeak)); out.replay_peak_album = number(tag.get_string(&ItemKey::ReplayGainAlbumPeak));
}
#[derive(Serialize)]
pub struct Cover { pub mime: String, pub data_b64: String }
#[derive(Serialize)]
pub struct Batch { pub tags: Vec<Option<Tags>>, pub covers: HashMap<String, Cover> }

fn clean(s: Option<impl AsRef<str>>) -> Option<String> { s.map(|x| x.as_ref().trim().to_string()).filter(|x| !x.is_empty()) }

/// The id of a cover picture; `coverKey` in src/lib/cover-key.js must give the same string. The first bytes of a JPEG are
/// nearly the same in every file, so samples from the whole picture are hashed (at most 1 KiB, whatever its size).
fn cover_key(data: &[u8]) -> String {
    const SAMPLES: usize = 64; const SAMPLE: usize = 16;
    let mut hash = 0x811c_9dc5_u32;
    let mut add = |bytes: &[u8]| for b in bytes { hash = (hash ^ u32::from(*b)).wrapping_mul(0x0100_0193); };
    if data.len() <= SAMPLES * SAMPLE { add(data) } else {
        for i in 0..SAMPLES { let at = (i as u64 * (data.len() - SAMPLE) as u64 / (SAMPLES as u64 - 1)) as usize; add(&data[at..at + SAMPLE]) }
    }
    format!("{}:h{hash:08x}", data.len())
}

fn read_one(path: &Path, known: &HashMap<String, ()>, covers: &Mutex<HashMap<String, Cover>>) -> Option<Tags> {
    let tf = Probe::open(path).ok()?.options(ParseOptions::new().read_properties(true).read_cover_art(true)).read().ok()?;
    let audio = tf.properties();
    let mut t = Tags { duration: Some(audio.duration().as_secs_f64()).filter(|d| *d > 0.0), ..Default::default() };
    t.extra.sample_rate = audio.sample_rate(); t.extra.bit_depth = audio.bit_depth(); t.extra.channels = audio.channels(); t.extra.bitrate = audio.audio_bitrate();
    if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
        t.title = clean(tag.title()); t.artist = clean(tag.artist()); t.album = clean(tag.album()); t.genre = clean(tag.genre());
        t.album_artist = clean(tag.get_string(&ItemKey::AlbumArtist)); t.year = tag.year().map(|y| y.to_string()).or_else(|| clean(tag.get_string(&ItemKey::RecordingDate)).map(|d| d.chars().take(4).collect()));
        t.track = tag.track(); t.track_total = tag.track_total(); t.disc = tag.disk();
        t.bpm = tag.get_string(&ItemKey::IntegerBpm).or_else(|| tag.get_string(&ItemKey::Bpm)).and_then(|b| b.trim().parse::<f64>().ok());
        t.key = clean(tag.get_string(&ItemKey::InitialKey));
        read_extra(tag, &mut t.extra);
        if let Some(pic) = tag.pictures().iter().find(|p| p.pic_type() == lofty::picture::PictureType::CoverFront).or_else(|| tag.pictures().first()) {
            let d = pic.data(); if !d.is_empty() {
                let key = cover_key(d);
                if !known.contains_key(&key) { if let Ok(mut c) = covers.lock() { c.entry(key.clone()).or_insert_with(|| Cover { mime: pic.mime_type().map(|m| m.to_string()).unwrap_or_else(|| "image/jpeg".into()), data_b64: base64::engine::general_purpose::STANDARD.encode(d) }); } }
                t.cover_key = Some(key);
            }
        }
    }
    Some(t)
}

#[cfg(test)]
pub fn read_batch(paths: Vec<String>, known: Vec<String>) -> Batch { read_batch_if(paths, known, &|_| true) }

/// `read_batch` for the files `allowed` accepts; the others come back as None, unopened.
pub fn read_batch_if(paths: Vec<String>, known: Vec<String>, allowed: &(dyn Fn(&Path) -> bool + Sync)) -> Batch {
    let known: HashMap<String, ()> = known.into_iter().map(|k| (k, ())).collect(); let covers = Mutex::new(HashMap::new());
    let next = Mutex::new(0usize); let out: Mutex<Vec<Option<Tags>>> = Mutex::new(vec![None; paths.len()]);
    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
    std::thread::scope(|sc| { for _ in 0..workers { sc.spawn(|| loop {
        let i = { let mut n = next.lock().unwrap(); let i = *n; *n += 1; i }; if i >= paths.len() { break; }
        // a damaged file that makes the parser panic costs its own entry, not the whole batch
        let p = Path::new(&paths[i]);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| if allowed(p) { read_one(p, &known, &covers) } else { None })).unwrap_or(None);
        out.lock().unwrap()[i] = r;
    }); } });
    Batch { tags: out.into_inner().unwrap(), covers: covers.into_inner().unwrap_or_else(|e| e.into_inner()) }
}

// ---- writing (the "apply tag edits to files" feature, off unless the user turns it on) -------------------------------
// Fields given are set; an empty string (or 0 for track/disc) removes the field. The file is never written in place:
// a copy next to it gets the new tags and then replaces the original in one rename, so a crash or a dropped network share
// leaves either the old file or the new one, never half of each. Returns the new size and mtime (ms).
#[derive(Serialize)]
pub struct Written { pub size: u64, pub mtime: u64 }
pub fn write(path: &Path, fields: &serde_json::Map<String, serde_json::Value>) -> Result<Written, String> {
    use lofty::{config::WriteOptions, tag::Tag};
    // a symbolic link stays a link: the file it points to is the one replaced
    let path = &std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());      // some virtual and network drives cannot resolve
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("bad file name")?;
    let tmp = path.with_file_name(format!(".bootleg-tmp-{name}"));      // keeps the extension: lofty picks the format by it
    std::fs::copy(path, &tmp).map_err(|e| format!("could not copy the file: {e}"))?;
    let res = (|| -> Result<(), String> {
        let mut tf = Probe::open(&tmp).and_then(|p| p.read()).map_err(|e| format!("could not read the tags: {e}"))?;
        if tf.primary_tag_mut().is_none() { let tt = tf.primary_tag_type(); tf.insert_tag(Tag::new(tt)); }
        let tag = tf.primary_tag_mut().ok_or("this file type cannot hold tags")?;
        for (k, v) in fields {
            let s = match v { serde_json::Value::String(s) => s.trim().to_string(), serde_json::Value::Number(n) => n.to_string(), serde_json::Value::Null => String::new(), _ => continue };
            let n = s.parse::<u32>().ok().filter(|n| *n > 0);
            match k.as_str() {
                "title" => if s.is_empty() { tag.remove_title() } else { tag.set_title(s) },
                "artist" => if s.is_empty() { tag.remove_artist() } else { tag.set_artist(s) },
                "album" => if s.is_empty() { tag.remove_album() } else { tag.set_album(s) },
                "genre" => if s.is_empty() { tag.remove_genre() } else { tag.set_genre(s) },
                "albumArtist" => if s.is_empty() { tag.remove_key(&ItemKey::AlbumArtist) } else { tag.insert_text(ItemKey::AlbumArtist, s); },
                "track" => match n { Some(n) => tag.set_track(n), None => tag.remove_track() },
                "disc" => match n { Some(n) => tag.set_disk(n), None => tag.remove_disk() },
                "year" => { tag.remove_year(); tag.remove_key(&ItemKey::RecordingDate); if let Some(n) = n { tag.set_year(n) } else if !s.is_empty() { tag.insert_text(ItemKey::RecordingDate, s); } }
                _ => {}
            }
        }
        tf.save_to_path(&tmp, WriteOptions::default()).map_err(|e| format!("could not write the tags: {e}"))?;
        crate::flush_to_disk(&tmp).map_err(|e| format!("could not save the file: {e}"))
    })();
    if let Err(e) = res { let _ = std::fs::remove_file(&tmp); return Err(e); }
    std::fs::rename(&tmp, path).map_err(|e| { let _ = std::fs::remove_file(&tmp); format!("could not replace the file: {e}") })?;
    let md = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let mtime = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
    Ok(Written { size: md.len(), mtime })
}

#[cfg(test)]
mod tests {
    use super::*;
    // Not a test: times the tag reader over a folder of your choosing (used to compare compiler settings).
    //   BOOTLEG_BENCH_DIR=<folder> cargo test --release bench_read_batch -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bench_read_batch() {
        let Ok(dir) = std::env::var("BOOTLEG_BENCH_DIR") else { eprintln!("set BOOTLEG_BENCH_DIR"); return; };
        let t = std::time::Instant::now(); let files = crate::scan::scan(Path::new(&dir), |_| {}); let scan_ms = t.elapsed().as_millis();
        let paths: Vec<String> = files.into_iter().map(|e| e.path).filter(|p| ["flac", "mp3", "m4a", "ogg"].iter().any(|x| p.ends_with(x))).collect();
        let mut best = u128::MAX; let mut read = 0;
        for _ in 0..5 { let t = std::time::Instant::now(); let b = read_batch(paths.clone(), vec![]); best = best.min(t.elapsed().as_millis()); read = b.tags.iter().filter(|x| x.is_some()).count(); }
        println!("bench: scan {scan_ms} ms, {} files, {read} read, best of 5: {best} ms", paths.len());
    }
    fn tiny_wav(p: &Path) {
        let data = [0u8; 8000];
        let mut h = b"RIFF".to_vec(); h.extend((36 + data.len() as u32).to_le_bytes()); h.extend(b"WAVEfmt "); h.extend(16u32.to_le_bytes()); h.extend(1u16.to_le_bytes()); h.extend(1u16.to_le_bytes());
        h.extend(8000u32.to_le_bytes()); h.extend(16000u32.to_le_bytes()); h.extend(2u16.to_le_bytes()); h.extend(16u16.to_le_bytes()); h.extend(b"data"); h.extend((data.len() as u32).to_le_bytes()); h.extend(data);
        std::fs::write(p, h).unwrap();
    }
    #[test]
    fn one_refused_or_crashing_file_does_not_cost_the_batch() {
        let d = std::env::temp_dir().join(format!("bootleg-tagbatch-{}", std::process::id())); let _ = std::fs::remove_dir_all(&d); std::fs::create_dir_all(&d).unwrap();
        let paths: Vec<String> = ["a.wav", "refused.wav", "crash.wav", "b.wav"].iter().map(|n| { let p = d.join(n); tiny_wav(&p); p.display().to_string() }).collect();
        // the panic stands in for a parser that panics on a damaged file
        let b = read_batch_if(paths, vec![], &|p| { if p.ends_with("crash.wav") { panic!("stand-in for a parser panic") } !p.ends_with("refused.wav") });
        assert_eq!(b.tags.iter().map(|t| t.is_some()).collect::<Vec<_>>(), vec![true, false, false, true]);
        let _ = std::fs::remove_dir_all(&d);
    }
    #[cfg(unix)]
    #[test]
    fn writing_through_a_link_changes_the_file_and_keeps_the_link() {
        let d = std::env::temp_dir().join(format!("bootleg-taglink-{}", std::process::id())); let _ = std::fs::remove_dir_all(&d); std::fs::create_dir_all(d.join("real")).unwrap();
        let (real, link) = (d.join("real/t.wav"), d.join("t.wav")); tiny_wav(&real); std::os::unix::fs::symlink(&real, &link).unwrap();
        write(&link, serde_json::json!({ "title": "Linked" }).as_object().unwrap()).unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "still a link");
        let covers = Mutex::new(HashMap::new());
        assert_eq!(read_one(&real, &HashMap::new(), &covers).unwrap().title.as_deref(), Some("Linked"));
        let _ = std::fs::remove_dir_all(&d);
    }
    // Needs ffmpeg for fixtures (skipped without it): writes, reads back, and checks the audio survived.
    #[test]
    fn write_then_read_back() {
        let dir = std::env::temp_dir().join(format!("bootleg-tagw-{}", std::process::id())); let _ = std::fs::create_dir_all(&dir);
        for (ext, codec) in [("flac", "flac"), ("mp3", "libmp3lame"), ("m4a", "aac")] {
            let f = dir.join(format!("t.{ext}"));
            let ok = std::process::Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", codec, "-metadata", "title=Teh Song", "-metadata", "genre=Rock"]).arg(&f).status().map(|s| s.success()).unwrap_or(false);
            if !ok { eprintln!("ffmpeg missing: skipped"); return; }
            let fields: serde_json::Map<String, serde_json::Value> = serde_json::from_str(r#"{"title":"The Song","albumArtist":"Various","year":"1999","track":3,"disc":1,"genre":""}"#).unwrap();
            let w = write(&f, &fields).unwrap(); assert!(w.size > 0);
            let known = HashMap::new(); let covers = Mutex::new(HashMap::new()); let t = read_one(&f, &known, &covers).expect(ext);
            assert_eq!(t.title.as_deref(), Some("The Song"), "{ext}"); assert_eq!(t.album_artist.as_deref(), Some("Various"), "{ext}");
            assert_eq!(t.year.as_deref(), Some("1999"), "{ext}"); assert_eq!(t.track, Some(3), "{ext}"); assert_eq!(t.disc, Some(1), "{ext}");
            assert_eq!(t.genre, None, "{ext}: an empty value removes the field"); assert!(t.duration.unwrap_or(0.0) > 1.5, "{ext}: audio intact");
            assert!(!dir.join(format!(".bootleg-tmp-t.{ext}")).exists(), "{ext}: no temp file left");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Needs ffmpeg for the fixture (skipped without it). The same names are asserted for the page reader in tests/tags.test.mjs.
    #[test]
    fn extra_fields_are_read() {
        let dir = std::env::temp_dir().join(format!("bootleg-tagx-{}", std::process::id())); let _ = std::fs::create_dir_all(&dir);
        let f = dir.join("x.flac");
        let mut c = std::process::Command::new("ffmpeg"); c.args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "flac"]);
        for m in ["composer=A. Writer", "ISRC=USABC2600001", "COMPILATION=1", "DISCTOTAL=2", "MUSICBRAINZ_TRACKID=rec-1", "MUSICBRAINZ_ALBUMID=rel-1", "REPLAYGAIN_TRACK_GAIN=-6.50 dB", "REPLAYGAIN_TRACK_PEAK=0.98"] { c.args(["-metadata", m]); }
        if !c.arg(&f).status().map(|s| s.success()).unwrap_or(false) { eprintln!("ffmpeg missing: skipped"); return; }
        let covers = Mutex::new(HashMap::new()); let t = read_one(&f, &HashMap::new(), &covers).unwrap().extra;
        assert_eq!(t.composer.as_deref(), Some("A. Writer")); assert_eq!(t.isrc.as_deref(), Some("USABC2600001")); assert_eq!(t.compilation, Some(true)); assert_eq!(t.disc_total, Some(2));
        assert_eq!(t.mb_recording_id.as_deref(), Some("rec-1")); assert_eq!(t.mb_release_id.as_deref(), Some("rel-1"));
        assert_eq!(t.replay_gain_track, Some(-6.5)); assert_eq!(t.replay_peak_track, Some(0.98)); assert_eq!(t.sample_rate, Some(44100)); assert_eq!(t.channels, Some(1));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cover_keys_see_the_whole_picture_and_match_the_page() {
        let big: Vec<u8> = (0..5000u32).map(|i| ((i * 31 + (i >> 8) + 7) & 255) as u8).collect();
        // the same two strings are asserted in tests/web-media.test.mjs
        assert_eq!(cover_key(&big), "5000:ha6df03fd");
        assert_eq!(cover_key(&big[..100]), "100:hdb23aea1");
        let mut other = big.clone(); *other.last_mut().unwrap() ^= 1;      // same length and start, a different picture
        assert_ne!(cover_key(&other), cover_key(&big));
    }
}
