//! Discovery (spec §2): the player announces `_bootleg-link._tcp.local.` while its link is on; the computer browses.
//! mDNS is link-local multicast, so it stays on the local network segment.
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use std::net::IpAddr;
use std::time::{Duration, Instant};

pub const SERVICE: &str = "_bootleg-link._tcp.local.";

/// An announcement; withdrawn when dropped.
pub struct Announce { daemon: ServiceDaemon, fullname: String }
impl Announce {
    /// `name`: the player's display name; `id`: its random id (never a hardware identifier); `caps`: e.g. "remote".
    pub fn start(name: &str, id: &str, port: u16, caps: &str) -> Result<Announce, String> {
        let daemon = ServiceDaemon::new().map_err(|e| format!("mdns: {e}"))?;
        // a host name made from the id, so two players never claim the same one
        let host = format!("bootleg-{}.local.", id.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect::<String>());
        let props = [("v", "1"), ("id", id), ("app", "bootleg-pod"), ("caps", caps)];
        let info = ServiceInfo::new(SERVICE, name, &host, "", port, &props[..]).map_err(|e| format!("mdns: {e}"))?.enable_addr_auto();
        let fullname = info.get_fullname().to_string();
        daemon.register(info).map_err(|e| format!("mdns: {e}"))?;
        Ok(Announce { daemon, fullname })
    }
}
impl Drop for Announce {
    fn drop(&mut self) {
        if let Ok(rx) = self.daemon.unregister(&self.fullname) { let _ = rx.recv_timeout(Duration::from_secs(1)); }
        let _ = self.daemon.shutdown();
    }
}

/// A player heard on the network.
#[derive(Debug, Clone, PartialEq)]
pub struct Found { pub name: String, pub id: String, pub addrs: Vec<IpAddr>, pub port: u16, pub caps: String, pub v: String }

/// Answers come in pieces (name and port, then the address; repeats without it): a player's addresses accumulate and
/// are never replaced by an empty set; the rest is the latest answer.
pub fn merge(out: &mut Vec<Found>, f: Found) {
    match out.iter_mut().find(|x| x.id == f.id) {
        Some(old) => { let mut addrs = old.addrs.clone(); for a in &f.addrs { if !addrs.contains(a) { addrs.push(*a) } } *old = Found { addrs, ..f }; }
        None => out.push(f),
    }
}

/// Listen for players for `wait`, and return each one heard (by id).
pub fn browse(wait: Duration) -> Result<Vec<Found>, String> {
    let daemon = ServiceDaemon::new().map_err(|e| format!("mdns: {e}"))?;
    let rx = daemon.browse(SERVICE).map_err(|e| format!("mdns: {e}"))?;
    let (t0, mut out): (Instant, Vec<Found>) = (Instant::now(), vec![]);
    while let Some(left) = wait.checked_sub(t0.elapsed()) {
        match rx.recv_timeout(left) {
            Ok(ServiceEvent::ServiceResolved(s)) => {
                let id = s.get_property_val_str("id").unwrap_or_default().to_string();
                let name = mdns_sd::instance_name_unescaped(s.get_fullname()).trim_end_matches(&format!(".{SERVICE}")).to_string();
                let f = Found { name, id: id.clone(), addrs: s.get_addresses_v4().into_iter().map(IpAddr::V4).collect(), port: s.get_port(), caps: s.get_property_val_str("caps").unwrap_or_default().into(), v: s.get_property_val_str("v").unwrap_or_default().into() };
                merge(&mut out, f);
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = daemon.stop_browse(SERVICE); let _ = daemon.shutdown();
    Ok(out)
}
