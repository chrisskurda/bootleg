// Writes a small fake iPod for the desktop self-test (scripts/selftest.sh): a database of three tracks, one of them
// copy-protected, and their files. The two importable tracks carry a rating and play counts the self-test checks.
// cargo run --example make_fixture -- <iPod root> <an audio file to use for both importable tracks>
#[path = "../tests/support/mod.rs"]
mod support;

use support::{fake_ipod, FixtureTrack, MAC_EPOCH_TO_UNIX_SECONDS};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [root, audio_path] = args.as_slice() else {
        eprintln!("usage: make_fixture <iPod root> <audio file>");
        std::process::exit(2);
    };
    let audio = std::fs::read(audio_path).expect("the audio file");
    let mut one = FixtureTrack::new(1, "Self Test iPod One", ":iPod_Control:Music:F00:ST01.mp3");
    one.artist = "Tester".into();
    one.album = "Self Test iPod".into();
    one.rating = 80;
    one.play_count = 16;
    one.skip_count = 2;
    one.last_played = MAC_EPOCH_TO_UNIX_SECONDS + 1_251_996_121;
    one.date_added = MAC_EPOCH_TO_UNIX_SECONDS + 1_200_673_000;
    let mut two = FixtureTrack::new(2, "Self Test iPod Two", ":iPod_Control:Music:F01:ST02.mp3");
    two.artist = "Tester".into();
    two.album = "Self Test iPod".into();
    let mut bought = FixtureTrack::new(3, "Self Test Bought", ":iPod_Control:Music:F01:ST03.m4p");
    bought.drm_user_id = 1;
    let files: [(&str, &[u8]); 3] = [(&one.location, &audio), (&two.location, &audio), (&bought.location, b"protected")];
    fake_ipod(std::path::Path::new(root), &[one.clone(), two.clone(), bought.clone()], &files, None);
    println!("fake iPod written to {root}");
}
