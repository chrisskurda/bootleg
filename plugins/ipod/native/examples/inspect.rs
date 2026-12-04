// Reads an iPod (or a copy of one) and prints counts: what an import would copy, skip and why. Writes nothing.
// cargo run --example inspect -- <iPod root> [<destination to plan against>]
use bootleg_plugin_ipod::{device, plan};
use std::collections::BTreeMap;
use std::path::PathBuf;

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(root) = args.next() else {
        eprintln!("usage: inspect <iPod root> [<destination>]");
        std::process::exit(2);
    };
    let destination = args.next().map(PathBuf::from).unwrap_or_else(|| std::env::temp_dir().join("bootleg-ipod-inspect"));
    let ipod = match device::open(&PathBuf::from(root)) {
        Ok(ipod) => ipod,
        Err(error) => {
            eprintln!("cannot open: {error}");
            std::process::exit(1);
        }
    };
    let db = &ipod.database;
    let count = |f: &dyn Fn(&bootleg_plugin_ipod::itunesdb::Track) -> bool| db.tracks.iter().filter(|t| f(t)).count();
    println!("database version 0x{:x}, {} tracks, {} playlists", db.version, db.tracks.len(), db.playlists.len());
    println!("protected {}, video {}, rated {}, played {}", count(&|t| t.is_protected()), count(&|t| t.is_video()), count(&|t| t.rating > 0), count(&|t| t.play_count > 0));
    println!("play counts applied {}, warnings {:?}, sysinfo keys {:?}", ipod.play_counts_applied, ipod.warnings, ipod.sysinfo.keys().collect::<Vec<_>>());
    for playlist in &db.playlists {
        println!("playlist: master={} items={}", playlist.is_master, playlist.track_ids.len());
    }
    let plan = plan::plan(&ipod, &plan::Options { destination: destination.clone(), ..Default::default() });
    let mut reasons = BTreeMap::new();
    for skipped in &plan.skipped {
        *reasons.entry(format!("{:?}", skipped.reason)).or_insert(0) += 1;
    }
    let under_destination = plan.copies.iter().filter(|c| c.destination.starts_with(&destination)).count();
    let numbered = plan.copies.iter().filter(|c| c.destination.to_string_lossy().contains(" (2)")).count();
    println!("plan: copy {} ({} under the destination, {} renamed \" (2)\"), skipped {:?}", plan.copies.len(), under_destination, numbered, reasons);
}
