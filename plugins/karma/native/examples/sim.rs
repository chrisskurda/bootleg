// A simulated Rio Karma on this computer, for the desktop self-test and for trying the plugin by hand:
//   cargo run --example sim -- [--password <pw>] <audio file>…   → prints "karma: 127.0.0.1:<port>" and serves until killed
// Each file becomes a tune (codec from its extension; title from its name); a playlist holds them in reverse order.
use bootleg_plugin_karma::sim::{self, Sim};
use std::{path::Path, sync::Arc};

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect(); let mut password = String::new();
    if args.first().map(String::as_str) == Some("--password") && args.len() > 1 { password = args.remove(1); args.remove(0); }
    let mut s = Sim::new("Rio Karma (sim)", &password); let mut fids = vec![];
    for (i, f) in args.iter().enumerate() {
        let p = Path::new(f); let data = std::fs::read(p).unwrap_or_else(|e| panic!("{f}: {e}"));
        let codec = match p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() { "flac" => "flac", "ogg" => "vorbis", "wav" => "wave", "wma" => "wma", _ => "mp3" };
        let fid = 16 * (17 + i as u32); fids.push(fid);
        let title = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Track").to_string(); let n = (i + 1).to_string();
        s.tune(fid, &[("title", &title), ("artist", "Karma Tester"), ("source", "Docked"), ("genre", "Test"), ("year", "2004"), ("codec", codec), ("tracknr", &n), ("duration", "5000"), ("play_count", "3"), ("play_last", "1102000000")], data);
    }
    fids.reverse(); s.playlist(16 * 200, "Docked Mix", &fids);
    let addr = sim::start(Arc::new(s)).expect("start the simulated Karma");
    println!("karma: {addr}");
    loop { std::thread::park(); }
}
