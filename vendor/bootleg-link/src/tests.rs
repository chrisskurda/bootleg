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
    for _ in 0..2 { write_frame(&mut *raw, &buf[..n]).unwrap(); }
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
    let any = [("10.9.9.9".parse().unwrap(), "0.0.0.0".parse().unwrap())];
    assert!(!in_subnets("8.8.8.8".parse().unwrap(), &any), "an interface with a /0 mask lets nobody in");
    assert!(!local_peer("8.8.8.8".parse().unwrap()) && local_peer("127.0.0.1".parse().unwrap()));
}

#[test]
fn allowed_networks_are_private_and_no_wider_than_a_slash_16() {
    let (net, mask) = private_net("10.32.82.54/23").unwrap();
    assert_eq!((net, mask), ("10.32.82.0".parse().unwrap(), "255.255.254.0".parse().unwrap()));
    assert!(in_subnets("10.32.83.9".parse().unwrap(), &[(net, mask)]) && !in_subnets("10.32.50.84".parse().unwrap(), &[(net, mask)]));
    assert!(private_net("192.168.0.0/16").is_some() && private_net("172.20.1.0/24").is_some() && private_net("fd00:1:2::/48").is_some());
    for s in ["10.0.0.0/8", "10.32.0.0/15", "8.8.8.0/24", "0.0.0.0/0", "100.64.0.0/16", "2001:db8::/48", "fd00::/32", "10.1.2.3", "nonsense/24"] {
        assert!(private_net(s).is_none(), "{s} refused");
    }
    assert_eq!(net_of("10.32.82.54".parse().unwrap(), 24), "10.32.82.0/24");
    assert_eq!(net_of("10.32.82.54".parse().unwrap(), 20), "10.32.80.0/20");
}

#[test]
fn private_networks_only_never_the_internet() {
    for ip in ["10.32.82.54", "172.16.0.9", "172.31.255.1", "192.168.0.118", "127.0.0.1", "::1", "fd12:3456::1", "::ffff:10.1.2.3"] {
        assert!(private_peer(ip.parse().unwrap()), "{ip} is private");
    }
    for ip in ["8.8.8.8", "172.32.0.1", "100.64.0.1", "169.254.1.1", "2001:4860::8888", "::ffff:8.8.8.8", "fe80::1"] {
        assert!(!private_peer(ip.parse().unwrap()), "{ip} is not");
    }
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

#[cfg(unix)]
#[test]
fn a_key_that_cant_be_read_is_not_replaced() {
    use std::os::unix::fs::PermissionsExt;
    let d = std::env::temp_dir().join(format!("link-key-{}", std::process::id())); let _ = std::fs::remove_dir_all(&d);
    let f = d.join("link-key");
    let a = Identity::load_or_create(&f).unwrap();
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o000)).unwrap();
    // root reads it anyway: nothing to check then
    if std::fs::read(&f).is_err() { assert!(Identity::load_or_create(&f).is_err()); }
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(Identity::load_or_create(&f).unwrap().public, a.public);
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
    // sent from another thread: 300 kB don't fit a loopback socket's buffer (Windows', 64 kB), so a sender that is also the reader hangs
    let sent = data.clone();
    let sender = std::thread::spawn(move || { c.conn.send("{\"type\":\"sync.file\"}").unwrap(); c.conn.send_bytes(&sent).unwrap(); c.conn.send_bytes(&[]).unwrap(); c.conn.send("{\"type\":\"sync.file_end\"}").unwrap(); c });
    assert_eq!(p.conn.recv_msg().unwrap(), Msg::Text("{\"type\":\"sync.file\"}".into()));
    assert_eq!(p.conn.recv_msg().unwrap(), Msg::Bin(data));
    assert_eq!(p.conn.recv_msg().unwrap(), Msg::Bin(vec![]));
    assert!(p.conn.recv().is_ok(), "JSON after binary");
    let mut c = sender.join().unwrap();
    assert!(c.conn.send_bytes(&vec![0u8; (1 << 20) + 1]).is_err(), "a binary message over 1 MiB is refused");
}

// §3a: the link over a USB cable (here a socket pair standing in for the accessory file at both ends): a session, its
// end by an empty frame, and a second session on the same cable
#[cfg(unix)]
#[test]
fn sessions_follow_each_other_on_one_cable() {
    use crate::usb::Accessory;
    use std::os::fd::{FromRawFd, IntoRawFd};
    let (a, b) = std::os::unix::net::UnixStream::pair().unwrap();
    let file = |s: std::os::unix::net::UnixStream| unsafe { std::fs::File::from_raw_fd(s.into_raw_fd()) };
    let (player_end, computer_end) = (Accessory::from_file(file(a)), Accessory::from_file(file(b)));
    let mut stale: Box<dyn Stream> = Stream::try_clone(&player_end).unwrap();
    let (pk, ck) = (Identity::generate().unwrap(), Identity::generate().unwrap());
    let player = std::thread::spawn(move || {
        let mut got = vec![];
        for _ in 0..2 {
            let s: Box<dyn Stream> = Stream::try_clone(&player_end).unwrap();
            let mut h = accept_stream(s, &pk, &Hello::new("pod-1", "Pod", "bootleg-pod")).unwrap();
            h.conn.send("hello from the player").unwrap();
            // until the computer ends the session
            loop { match h.conn.recv() { Ok(m) => got.push(m), Err(e) => { assert_eq!(e.kind(), std::io::ErrorKind::UnexpectedEof); break } } }
        }
        got
    });
    for i in 0..2 {
        let s: Box<dyn Stream> = Stream::try_clone(&computer_end).unwrap();
        let mut h = connect_stream(s, &ck, &Hello::new("pc-1", "PC", "bootleg")).unwrap();
        assert_eq!(h.peer.id, "pod-1");
        assert_eq!(h.conn.recv().unwrap(), "hello from the player");
        // a big message crosses in many pieces
        h.conn.send(&format!("session {i}: {}", "x".repeat(70_000))).unwrap();
        let (_r, w) = h.conn.split();
        w.shutdown();
        // the player answers an ended session with its own end, left on the cable for the next handshake to skip
        stale.write_all(&END_OF_SESSION).unwrap();
    }
    let got = player.join().unwrap();
    assert_eq!(got.len(), 2);
    assert!(got[0].starts_with("session 0: xxx") && got[1].starts_with("session 1: xxx") && got[1].len() == 70_011);
}

// §3a: a handshake left halfway (the computer gave up after the player's answer) is abandoned when the computer starts
// over with an empty frame, and the next handshake on the same cable works
#[cfg(unix)]
#[test]
fn a_handshake_left_halfway_is_abandoned_on_an_empty_frame() {
    use crate::usb::Accessory;
    use std::os::fd::{FromRawFd, IntoRawFd};
    let (a, b) = std::os::unix::net::UnixStream::pair().unwrap();
    let file = |s: std::os::unix::net::UnixStream| unsafe { std::fs::File::from_raw_fd(s.into_raw_fd()) };
    let (player_end, mut computer_end) = (Accessory::from_file(file(a)), Accessory::from_file(file(b)));
    let pk = Identity::generate().unwrap();
    let player = std::thread::spawn(move || {
        let mut results = vec![];
        for _ in 0..2 { results.push(accept_stream(Stream::try_clone(&player_end).unwrap(), &pk, &Hello::new("pod-1", "Pod", "bootleg-pod")).map(|h| h.peer.id)); }
        results
    });
    // a first message, then nothing: read the player's answer and give up
    let mut hs = builder().unwrap().local_private_key(&Identity::generate().unwrap().private).unwrap().build_initiator().unwrap();
    let mut buf = vec![0u8; MAX_FRAME]; let n = hs.write_message(&[], &mut buf).unwrap();
    write_frame(&mut computer_end, &buf[..n]).unwrap();
    read_frame(&mut computer_end).unwrap();
    // starting over, as the computer does before each session
    computer_end.write_all(&END_OF_SESSION).unwrap();
    let h = connect_stream(Stream::try_clone(&computer_end).unwrap(), &Identity::generate().unwrap(), &Hello::new("pc-1", "PC", "bootleg")).unwrap();
    assert_eq!(h.peer.id, "pod-1");
    let r = player.join().unwrap();
    assert!(r[0].is_err() && r[1].as_deref() == Ok("pc-1"), "{r:?}");
}

// ---- the pairing code's commitment (spec §5, revision 1.3)
/// The handshake as it was before: no commitment in message 1, a plain hello in 2 and 3
fn old_initiator(addr: std::net::SocketAddr, me: &Identity, hello: &Hello) -> Result<Handshaken, String> {
    let mut stream: Box<dyn Stream> = Box::new(TcpStream::connect(addr).unwrap());
    let mut hs = builder()?.local_private_key(&me.private).map_err(noise_err)?.build_initiator().map_err(noise_err)?;
    let (mut buf, mut payload) = (vec![0u8; MAX_FRAME], vec![0u8; MAX_FRAME]);
    let n = hs.write_message(&[], &mut buf).map_err(noise_err)?; write_frame(&mut *stream, &buf[..n]).map_err(|e| e.to_string())?;
    let m2 = read_hs_frame(&mut *stream).map_err(|e| e.to_string())?; let p = hs.read_message(&m2, &mut payload).map_err(noise_err)?;
    let peer = hello_of(&payload[..p])?;
    let n = hs.write_message(&serde_json::to_vec(hello).unwrap(), &mut buf).map_err(noise_err)?; write_frame(&mut *stream, &buf[..n]).map_err(|e| e.to_string())?;
    finish(Done { hs, stream, peer }, |_, hash| Ok((pairing_code(hash), false)))
}

#[test]
fn both_sides_commit_and_show_the_same_code() {
    let (p, c) = pair();
    assert!(p.committed && c.committed);
    assert_eq!(p.code, c.code);
}

#[test]
fn an_older_computer_still_connects_but_is_not_committed() {
    let l = TcpListener::bind(("127.0.0.1", 0)).unwrap(); let addr = l.local_addr().unwrap();
    let player = Identity::generate().unwrap();
    let t = std::thread::spawn(move || { let (s, _) = l.accept().unwrap(); accept(s, &player, &Hello::new("pod-1", "Pocket", "bootleg-pod")).unwrap() });
    let c = old_initiator(addr, &Identity::generate().unwrap(), &Hello::new("mac-1", "Desk", "bootleg")).unwrap();
    let p = t.join().unwrap();
    assert!(!p.committed && !c.committed, "the callers refuse to pair a new peer on this");
    assert_eq!(p.code, c.code);
}

#[test]
fn a_nonce_that_is_not_the_one_committed_to_is_refused() {
    let l = TcpListener::bind(("127.0.0.1", 0)).unwrap(); let addr = l.local_addr().unwrap();
    let player = Identity::generate().unwrap();
    let t = std::thread::spawn(move || { let (s, _) = l.accept().unwrap(); accept(s, &player, &Hello::new("pod-1", "Pocket", "bootleg-pod")) });
    // an initiator that commits to one nonce and reveals another
    let me = Identity::generate().unwrap();
    let mut stream: Box<dyn Stream> = Box::new(TcpStream::connect(addr).unwrap());
    let mut hs = builder().unwrap().local_private_key(&me.private).unwrap().build_initiator().unwrap();
    let (mut buf, mut payload) = (vec![0u8; MAX_FRAME], vec![0u8; MAX_FRAME]);
    let n = hs.write_message(&commit_of(&fresh_nonce().unwrap()).unwrap(), &mut buf).unwrap(); write_frame(&mut *stream, &buf[..n]).unwrap();
    let m2 = read_hs_frame(&mut *stream).unwrap(); hs.read_message(&m2, &mut payload).unwrap();
    let n = hs.write_message(&hello_with(&Hello::new("mac-1", "Desk", "bootleg"), "nonce", &fresh_nonce().unwrap()), &mut buf).unwrap(); write_frame(&mut *stream, &buf[..n]).unwrap();
    let r = t.join().unwrap();
    assert!(r.err().is_some_and(|e| e.contains("not the one it committed to")));
}

#[test]
fn a_nonce_never_revealed_is_refused() {
    let l = TcpListener::bind(("127.0.0.1", 0)).unwrap(); let addr = l.local_addr().unwrap();
    let player = Identity::generate().unwrap();
    let t = std::thread::spawn(move || { let (s, _) = l.accept().unwrap(); accept(s, &player, &Hello::new("pod-1", "Pocket", "bootleg-pod")) });
    let me = Identity::generate().unwrap();
    let mut stream: Box<dyn Stream> = Box::new(TcpStream::connect(addr).unwrap());
    let mut hs = builder().unwrap().local_private_key(&me.private).unwrap().build_initiator().unwrap();
    let (mut buf, mut payload) = (vec![0u8; MAX_FRAME], vec![0u8; MAX_FRAME]);
    let n = hs.write_message(&commit_of(&fresh_nonce().unwrap()).unwrap(), &mut buf).unwrap(); write_frame(&mut *stream, &buf[..n]).unwrap();
    let m2 = read_hs_frame(&mut *stream).unwrap(); hs.read_message(&m2, &mut payload).unwrap();
    let n = hs.write_message(&serde_json::to_vec(&Hello::new("mac-1", "Desk", "bootleg")).unwrap(), &mut buf).unwrap(); write_frame(&mut *stream, &buf[..n]).unwrap();
    assert!(t.join().unwrap().err().is_some_and(|e| e.contains("never revealed")));
}
