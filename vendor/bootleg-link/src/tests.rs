use super::*;
use std::net::{Ipv4Addr, TcpListener};

fn pair() -> (Handshaken, Handshaken) {
    let l = TcpListener::bind(("127.0.0.1", 0)).unwrap(); let addr = l.local_addr().unwrap();
    let player = Identity::generate().unwrap();
    let t = std::thread::spawn(move || { let (s, _) = l.accept().unwrap(); accept(s, &player, &Hello::new("pod-1", "Pocket", "bootleg-pod")).unwrap() });
    let computer = connect(addr, &Identity::generate().unwrap(), &Hello::new("mac-1", "Desk", "bootleg")).unwrap();
    (t.join().unwrap(), computer)
}

#[test]
fn handshake_codes_keys_and_messages() {
    let (mut p, mut c) = pair();
    assert_eq!(p.code, c.code, "both screens show the same pairing code");
    assert!(p.code.len() == 7 && p.code.as_bytes()[3] == b' ');
    assert_eq!((p.peer.name.as_str(), c.peer.name.as_str()), ("Desk", "Pocket"));
    assert_ne!(p.peer_key, c.peer_key);
    p.conn.send(&serde_json::to_string(&Verdict::paired()).unwrap()).unwrap();
    assert_eq!(serde_json::from_str::<Verdict>(&c.conn.recv().unwrap()).unwrap(), Verdict::paired());
    // a message bigger than one frame (a cover image) and an empty one
    let big = format!("{{\"type\":\"cover\",\"data\":\"{}\"}}", "x".repeat(200_000));
    c.conn.send(&big).unwrap(); c.conn.send("").unwrap(); c.conn.send("{\"type\":\"state\"}").unwrap();
    assert_eq!(p.conn.recv().unwrap(), big); assert_eq!(p.conn.recv().unwrap(), ""); assert_eq!(p.conn.recv().unwrap(), "{\"type\":\"state\"}");
    // split: a reader thread and a writer, both directions at once
    let (mut pr, mut pw) = p.conn.split(); let (mut cr, mut cw) = c.conn.split();
    let t = std::thread::spawn(move || (0..50).map(|_| pr.recv().unwrap()).collect::<Vec<_>>());
    for i in 0..50 { cw.send(&format!("c{i}")).unwrap(); pw.send(&format!("p{i}")).unwrap(); }
    let got_p = t.join().unwrap(); let got_c: Vec<_> = (0..50).map(|_| cr.recv().unwrap()).collect();
    assert_eq!(got_p, (0..50).map(|i| format!("c{i}")).collect::<Vec<_>>()); assert_eq!(got_c, (0..50).map(|i| format!("p{i}")).collect::<Vec<_>>());
}

#[test]
fn a_replayed_frame_is_refused() {
    let (mut p, c) = pair();
    // capture one real frame from the computer, deliver it, then deliver the same bytes again
    let mut raw = c.conn.try_clone_stream().unwrap();
    let (_cr, mut cw) = c.conn.split();
    let mut buf = vec![0u8; MAX_FRAME]; let n = cw.state.write_message(0, &[1, b'x'], &mut buf).unwrap();
    for _ in 0..2 { write_frame(&mut raw, &buf[..n]).unwrap(); }
    assert_eq!(p.conn.recv().unwrap(), "x");
    assert!(p.conn.recv().is_err(), "the same frame again does not decrypt");
}

#[test]
fn tampered_traffic_is_refused() {
    let (mut p, c) = pair();
    // write a frame that was not made by the computer's Noise state
    let mut s = c.conn.try_clone_stream().unwrap();
    let junk = vec![7u8; 40]; std::io::Write::write_all(&mut s, &(junk.len() as u16).to_be_bytes()).unwrap(); std::io::Write::write_all(&mut s, &junk).unwrap();
    assert!(p.conn.recv().is_err());
}

#[test]
fn a_known_player_with_a_new_key_is_refused() {
    let (_p, c) = pair();
    let mut peers = Peers::load(None);
    assert_eq!(check_player(&peers, &c), Ok(false), "new player: needs pairing");
    peers.add(&c.peer_key, &c.peer).unwrap();
    assert_eq!(check_player(&peers, &c), Ok(true));
    let (_p2, c2) = pair();      // same id "pod-1", a different key
    assert!(check_player(&peers, &c2).unwrap_err().contains("key changed"));
}

#[test]
fn local_subnets_only() {
    let nets = [(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20)), IpAddr::V4(Ipv4Addr::new(255, 255, 255, 0)))];
    assert!(in_subnets("192.168.1.77".parse().unwrap(), &nets));
    assert!(!in_subnets("192.168.2.77".parse().unwrap(), &nets));
    assert!(!in_subnets("8.8.8.8".parse().unwrap(), &nets));
    assert!(in_subnets("127.0.0.1".parse().unwrap(), &[]) && in_subnets("::1".parse().unwrap(), &[]));
    assert!(in_subnets("::ffff:192.168.1.5".parse().unwrap(), &nets), "IPv4-mapped IPv6");
    assert!(!in_subnets("10.0.0.1".parse().unwrap(), &[]), "no interfaces known: refused (fails closed)");
    assert!(!local_peer("8.8.8.8".parse().unwrap()) && local_peer("127.0.0.1".parse().unwrap()));
}

#[test]
fn pairing_prompts_are_rate_limited() {
    let (mut g, ip) = (Gate::default(), "192.168.1.9".parse().unwrap());
    for _ in 0..2 { assert!(g.allows(ip)); g.refused(ip); }
    assert!(g.allows(ip)); g.refused(ip);
    assert!(!g.allows(ip), "three refusals in a minute: ignored");
    assert!(g.allows("192.168.1.10".parse().unwrap()), "other addresses unaffected");
}

#[test]
fn identity_and_peers_persist() {
    let d = std::env::temp_dir().join(format!("link-test-{}", std::process::id())); let _ = std::fs::remove_dir_all(&d);
    let a = Identity::load_or_create(&d.join("link-key")).unwrap(); let b = Identity::load_or_create(&d.join("link-key")).unwrap();
    assert_eq!(a.public, b.public);
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; assert_eq!(std::fs::metadata(d.join("link-key")).unwrap().permissions().mode() & 0o777, 0o600); }
    let mut p = Peers::load(Some(&d.join("peers.json"))); p.add(&a.public, &Hello::new("mac-1", "Desk", "bootleg")).unwrap();
    let q = Peers::load(Some(&d.join("peers.json"))); assert!(q.known(&a.public).is_some());
    let mut q = q; q.forget("mac-1").unwrap(); assert!(Peers::load(Some(&d.join("peers.json"))).list.is_empty());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn pairing_code_is_six_digits_from_the_hash() {
    assert_eq!(pairing_code(&[0, 0, 0, 7, 9]), "000 007");
    assert_eq!(pairing_code(&[0xff, 0xff, 0xff, 0xff]), "967 295");
}

// mDNS on this machine's real network interfaces (multicast must be allowed here)
#[test]
fn announce_and_browse() {
    let id = format!("t{}", std::process::id());
    let a = discovery::Announce::start("Link test player", &id, 48123, "remote").unwrap();
    let found = discovery::browse(Duration::from_secs(4)).unwrap();
    let me = found.iter().find(|f| f.id == id);
    assert!(me.is_some(), "not heard: {found:?}");
    let me = me.unwrap(); assert_eq!((me.port, me.caps.as_str(), me.name.as_str(), me.v.as_str()), (48123, "remote", "Link test player", "1"));
    drop(a);
}

#[test]
fn discovery_answers_in_pieces_keep_their_address() {
    use discovery::{merge, Found};
    let f = |addrs: Vec<IpAddr>| Found { name: "Tab".into(), id: "pod-1".into(), addrs, port: 8897, caps: "remote".into(), v: "1".into() };
    let ip: IpAddr = "192.0.2.65".parse().unwrap();      // a documentation address (RFC 5737)
    let mut out = vec![];
    merge(&mut out, f(vec![])); assert!(out[0].addrs.is_empty());
    merge(&mut out, f(vec![ip])); assert_eq!(out[0].addrs, vec![ip]);
    merge(&mut out, f(vec![])); assert_eq!(out[0].addrs, vec![ip], "a later answer without the address doesn't wipe it");
    assert_eq!(out.len(), 1);
}

#[test]
fn binary_messages_between_json() {
    let (mut p, mut c) = pair();
    let data: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
    c.conn.send("{\"type\":\"sync.file\"}").unwrap(); c.conn.send_bytes(&data).unwrap(); c.conn.send_bytes(&[]).unwrap(); c.conn.send("{\"type\":\"sync.file_end\"}").unwrap();
    assert_eq!(p.conn.recv_msg().unwrap(), Msg::Text("{\"type\":\"sync.file\"}".into()));
    assert_eq!(p.conn.recv_msg().unwrap(), Msg::Bin(data));
    assert_eq!(p.conn.recv_msg().unwrap(), Msg::Bin(vec![]));
    assert!(p.conn.recv().is_ok(), "JSON after binary");
    assert!(c.conn.send_bytes(&vec![0u8; (1 << 20) + 1]).is_err(), "a binary message over 1 MiB is refused");
}
