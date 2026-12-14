// Finding a docked Karma: it answers an SSDP search (UPnP's discovery, UDP multicast 239.255.255.250:1900) for the
// service type `urn:empeg-com:protocol2` (the Karma's protocol comes from empeg, who made the Rio car players), with a
// LOCATION of http://<address>:<port> for PEARL. Listening only: nothing is announced.
use std::{
    net::{Ipv4Addr, SocketAddr, UdpSocket},
    time::{Duration, Instant},
};

pub const ST: &str = "urn:empeg-com:protocol2";

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Found { pub host: String, pub port: u16, pub server: String }

/// A search reply → the Karma's address and PEARL port (None for replies to other searches).
pub fn parse_reply(text: &str) -> Option<Found> {
    let header = |name: &str| text.lines().find_map(|l| { let (k, v) = l.split_once(':')?; k.trim().eq_ignore_ascii_case(name).then(|| v.trim().to_string()) });
    if !header("ST").map_or(false, |s| s.eq_ignore_ascii_case(ST)) { return None; }
    let loc = header("LOCATION")?; let rest = loc.split_once("://").map_or(loc.as_str(), |(_, r)| r);
    let hostport = rest.split('/').next()?; let (host, port) = hostport.rsplit_once(':').map(|(h, p)| (h, p.parse().ok())).unwrap_or((hostport, Some(crate::pearl::PORT)));
    Some(Found { host: host.to_string(), port: port?, server: header("SERVER").unwrap_or_default() })
}

pub fn discover(wait: Duration) -> std::io::Result<Vec<Found>> {
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?; sock.set_multicast_ttl_v4(2)?;
    let msg = format!("M-SEARCH * HTTP/1.1\r\nHost: 239.255.255.250:1900\r\nMan: \"ssdp:discover\"\r\nST: {ST}\r\nMX: 2\r\n\r\n");
    let to = SocketAddr::from((Ipv4Addr::new(239, 255, 255, 250), 1900));
    for _ in 0..2 { sock.send_to(msg.as_bytes(), to)?; }
    let (t0, mut out, mut buf) = (Instant::now(), Vec::<Found>::new(), [0u8; 2048]);
    while let Some(left) = wait.checked_sub(t0.elapsed()) {
        sock.set_read_timeout(Some(left.max(Duration::from_millis(10))))?;
        match sock.recv_from(&mut buf) {
            Ok((n, _)) => if let Some(f) = parse_reply(&String::from_utf8_lossy(&buf[..n])) { if !out.contains(&f) { out.push(f); } },
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => break,
            Err(e) => return Err(e),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_karma_reply_gives_its_address_and_port() {
        let r = "HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLOCATION: http://192.168.1.40:8302/\r\nSERVER: Rio Karma/1.68 UPnP/1.0\r\nST: urn:empeg-com:protocol2\r\nUSN: uuid:x::urn:empeg-com:protocol2\r\n\r\n";
        assert_eq!(parse_reply(r), Some(Found { host: "192.168.1.40".into(), port: 8302, server: "Rio Karma/1.68 UPnP/1.0".into() }));
        assert_eq!(parse_reply("HTTP/1.1 200 OK\r\nlocation: http://10.0.0.9:4444\r\nst: urn:empeg-com:protocol2\r\n\r\n").map(|f| (f.host, f.port)), Some(("10.0.0.9".into(), 4444)));
        assert_eq!(parse_reply("HTTP/1.1 200 OK\r\nLOCATION: http://192.168.0.138:1999/\r\nST: upnp:rootdevice\r\n\r\n"), None, "a TV answering another search");
    }
}
