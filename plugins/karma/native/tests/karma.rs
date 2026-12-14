// The Karma client against the simulated Karma (src/sim.rs): sign-in, the read lock, BUSY answers, file details, reading
// files in chunks, a wrong password, idle close and reconnecting, and that nothing that could change a player is sent.
use bootleg_plugin_karma::{karma::{Karma, KarmaFile, CHUNK}, pearl, sim::{self, Sim}};
use std::{sync::Arc, time::Duration};

fn bytes(n: usize, seed: u8) -> Vec<u8> { (0..n).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed)).collect() }
fn karma_with(password: &str) -> (Arc<Sim>, std::net::SocketAddr) {
    let mut s = Sim::new("Rio Karma", password);
    s.tune(272, &[("title", "Low Pressure"), ("artist", "The Isobars"), ("source", "Forecast"), ("codec", "flac"), ("duration", "61000"), ("tracknr", "1"), ("play_count", "12"), ("play_last", "1100000000")], bytes(300_001, 1));
    s.tune(288, &[("title", "High Front"), ("artist", "The Isobars"), ("source", "Forecast"), ("codec", "mp3"), ("bitrate", "vs192"), ("tracknr", "2")], bytes(1000, 2));
    s.playlist(304, "Commute", &[288, 272]);
    let s = Arc::new(s); let a = sim::start(s.clone()).unwrap(); (s, a)
}

#[test]
fn signs_in_reads_details_and_skips_busy_answers() {
    let (s, a) = karma_with("");
    let k = Karma::new(&a.to_string(), "");
    let (d, st) = k.device().unwrap(); assert_eq!(d.name, "Rio Karma"); assert_eq!(d.version, "1.68"); assert_eq!(st.unwrap().files, 3);
    let (settings, details) = k.details().unwrap();
    assert!(String::from_utf8_lossy(&settings).contains("device_generation=5"));
    let text = String::from_utf8_lossy(&details); assert!(text.starts_with("fid=272\ntype=tune\n") && text.contains("title=Commute") && text.ends_with("\n\n"), "{text}");
    assert_eq!(s.stats().busy, 1, "a BUSY came first and was skipped");
    assert_eq!(s.stats().locks, 1, "one connection, one read lock");
}

#[test]
fn reads_a_file_in_chunks_whatever_the_reader_asks_for() {
    let (s, a) = karma_with("");
    let want = bytes(300_001, 1); let f = KarmaFile::new(Arc::new(Karma::new(&a.to_string(), "")), 272, want.len() as u64, "audio/flac");
    let (mut got, mut buf) = (Vec::new(), vec![0u8; 8192]);
    loop { let n = f.read_at(got.len() as u64, &mut buf).unwrap(); if n == 0 { break; } got.extend_from_slice(&buf[..n]); }
    assert_eq!(got, want, "300001 bytes: two whole chunks and an odd tail");
    assert_eq!(s.stats().reads as u64, (want.len() as u64 + CHUNK - 1) / CHUNK, "each chunk asked for once, not once per 8 KiB");
    let mut b = [0u8; 10]; assert_eq!(f.read_at(299_995, &mut b).unwrap(), 6); assert_eq!(&b[..6], &want[299_995..]);
    let mut b = [0u8; 3]; assert_eq!(f.read_at(131_073, &mut b).unwrap(), 3); assert_eq!(&b, &want[131_073..131_076], "an odd offset");
    assert_eq!(f.read_at(300_001, &mut b).unwrap(), 0, "past the end");
}

#[test]
fn a_wrong_password_is_refused_and_reads_nothing() {
    let (s, a) = karma_with("sesame");
    let e = Karma::new(&a.to_string(), "nope").device().unwrap_err();
    assert_eq!(e.kind(), std::io::ErrorKind::PermissionDenied); assert!(e.to_string().contains("password"), "{e}");
    assert_eq!(s.stats().connections, 1, "not retried: a refused password stays refused");
    let (d, _) = Karma::new(&a.to_string(), "sesame").device().unwrap(); assert_eq!(d.name, "Rio Karma");
}

#[test]
fn an_idle_connection_lets_go_and_the_next_read_reconnects() {
    let (s, a) = karma_with("");
    let k = Karma::new(&a.to_string(), ""); k.device().unwrap();
    assert!(!k.close_if_idle(Duration::from_secs(60)), "not idle yet");
    assert!(k.close_if_idle(Duration::ZERO) && !k.is_open());
    std::thread::sleep(Duration::from_millis(50));
    let st = s.stats(); assert_eq!((st.unlocks, st.hangups), (1, 1), "lock released and hung up");
    assert_eq!(k.read(288, 0, 8).unwrap().len(), 8); assert_eq!(s.stats().connections, 2);
}

#[test]
fn nothing_that_could_change_the_karma_is_ever_sent() {
    let (s, a) = karma_with("");
    let k = Arc::new(Karma::new(&a.to_string(), "")); k.device().unwrap(); k.details().unwrap();
    let f = KarmaFile::new(k.clone(), 288, 1000, "audio/mpeg"); let mut b = vec![0u8; 1000]; f.read_at(0, &mut b).unwrap(); k.close();
    std::thread::sleep(Duration::from_millis(50));
    let st = s.stats(); assert_eq!(st.writes, 0); assert_eq!(st.write_locks, 0);
    assert!(pearl::READ_ONLY.iter().all(|c| ![pearl::WRITE_FILE_CHUNK, pearl::DELETE_FILE, pearl::UPDATE_FILE_DETAILS, pearl::FORMAT_STORAGE, pearl::PREPARE, pearl::UPDATE_DEVICE_SETTINGS, pearl::DEVICE_OPERATION].contains(c)));
}

#[test]
fn an_address_without_a_port_gets_8302() {
    assert_eq!(bootleg_plugin_karma::karma::resolve("127.0.0.1").unwrap().port(), 8302);
    assert_eq!(bootleg_plugin_karma::karma::resolve("127.0.0.1:9000").unwrap().port(), 9000);
}
