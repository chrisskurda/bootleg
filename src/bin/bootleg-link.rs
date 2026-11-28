//! bootleg-link: try the link from a terminal (the desktop app uses the library itself).
//!   bootleg-link browse [seconds]                 players heard on this network
//!   bootleg-link connect <host:port> [--key FILE] connect, show the pairing code, wait for the player's answer, then
//!                                                 send a sample player state and print what the player sends back
//! The computer's key is kept in FILE (default: ./bootleg-link-key); its paired players beside it (…-peers.json).
use bootleg_link::{check_player, connect, discovery, Hello, Identity, Peers, Verdict};
use std::time::Duration;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |n: &str| args.iter().position(|a| a == n).and_then(|i| args.get(i + 1)).cloned();
    match args.first().map(String::as_str) {
        Some("browse") => {
            let secs = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(4);
            match discovery::browse(Duration::from_secs(secs)) {
                Ok(v) if v.is_empty() => println!("no players heard in {secs} s"),
                Ok(v) => for f in v { println!("{}  id={}  {}:{}  caps={}  v={}", f.name, f.id, f.addrs.iter().map(|a| a.to_string()).collect::<Vec<_>>().join(","), f.port, f.caps, f.v) },
                Err(e) => { eprintln!("{e}"); std::process::exit(1) }
            }
        }
        Some("connect") => {
            let Some(addr) = args.get(1).and_then(|a| a.parse().ok()) else { eprintln!("connect <host:port>"); std::process::exit(2) };
            let key = std::path::PathBuf::from(arg("--key").unwrap_or_else(|| "bootleg-link-key".into()));
            let me = Identity::load_or_create(&key).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            let mut peers = Peers::load(Some(&key.with_extension("peers.json")));
            let mut h = connect(addr, &me, &Hello::new("cli", "bootleg-link (terminal)", "bootleg-link")).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            let known = check_player(&peers, &h).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            if !known { println!("pairing with {}: code {} (check the player shows the same, then press A there)", h.peer.name, h.code); }
            h.conn.set_read_timeout(Some(bootleg_link::PAIR_WAIT + Duration::from_secs(5)));
            let v: Verdict = serde_json::from_str(&h.conn.recv().unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) })).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            println!("player says: {}", serde_json::to_string(&v).unwrap_or_default());
            if !v.ok { std::process::exit(1) }
            if v.paired { peers.add(&h.peer_key, &h.peer).unwrap_or_else(|e| eprintln!("{e}")); }
            h.conn.send(r#"{"type":"state","playing":true,"pos":42,"dur":240,"volume":0.6,"shuffle":false,"repeat":"off","index":0,"count":1,"track":{"title":"Link test","artist":"bootleg-link","album":"Encrypted"},"stems":[]}"#).ok();
            h.conn.set_read_timeout(Some(Duration::from_secs(30)));
            println!("sent a player state; commands from the player for 30 s (press buttons on its Remote page):");
            while let Ok(m) = h.conn.recv() { println!("  {m}"); }
        }
        _ => { eprintln!("usage: bootleg-link browse [seconds] | connect <host:port> [--key FILE]"); std::process::exit(2) }
    }
}
