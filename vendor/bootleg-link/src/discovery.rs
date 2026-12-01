//! Discovery (spec §2): the player announces `_bootleg-link._tcp.local.` while its link is on; the computer browses.
//! mDNS is link-local multicast, so it stays on the local network segment.
#[cfg(not(target_os = "ios"))]
use mdns_sd::ServiceInfo;
use mdns_sd::{ServiceDaemon, ServiceEvent};
use std::net::IpAddr;
use std::time::{Duration, Instant};

pub const SERVICE: &str = "_bootleg-link._tcp.local.";

/// An announcement; withdrawn when dropped.
#[cfg(not(target_os = "ios"))]
pub struct Announce { daemon: ServiceDaemon, fullname: String }
#[cfg(not(target_os = "ios"))]
impl Announce {
    /// `name`: the player's display name; `id`: its random id (never a hardware identifier); `caps`: e.g. "remote".
    pub fn start(name: &str, id: &str, port: u16, caps: &str) -> Result<Announce, String> {
        let daemon = ServiceDaemon::new().map_err(|e| format!("mdns: {e}"))?;
        // a host name made from the id, so two players never claim the same one
        let host = format!("bootleg-{}.local.", id.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect::<String>());
        let props = txt_pairs(id, caps);
        let info = ServiceInfo::new(SERVICE, name, &host, "", port, &props[..]).map_err(|e| format!("mdns: {e}"))?.enable_addr_auto();
        let fullname = info.get_fullname().to_string();
        daemon.register(info).map_err(|e| format!("mdns: {e}"))?;
        Ok(Announce { daemon, fullname })
    }
}
#[cfg(not(target_os = "ios"))]
impl Drop for Announce {
    fn drop(&mut self) {
        if let Ok(rx) = self.daemon.unregister(&self.fullname) { let _ = rx.recv_timeout(Duration::from_secs(1)); }
        let _ = self.daemon.shutdown();
    }
}

/// The TXT record's keys (spec §2).
fn txt_pairs<'a>(id: &'a str, caps: &'a str) -> [(&'a str, &'a str); 4] { [("v", "1"), ("id", id), ("app", "bootleg-pod"), ("caps", caps)] }

/// The TXT record as DNS wants it: each `key=value` preceded by its length (one byte; longer ones are left out).
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn txt_record(pairs: &[(&str, &str)]) -> Vec<u8> {
    let mut out = vec![];
    for (k, v) in pairs {
        let e = format!("{k}={v}");
        if e.len() <= 255 { out.push(e.len() as u8); out.extend_from_slice(e.as_bytes()); }
    }
    out
}

/// iOS: announced through the system's mDNSResponder (`DNSServiceRegister`, in libSystem). iOS 14 and later drop the
/// raw multicast mdns-sd sends unless Apple grants the app a multicast entitlement; Bonjour through the system needs
/// only Info.plist's `NSBonjourServices` and `NSLocalNetworkUsageDescription` (and the person allowing local network
/// access when asked). The host name and addresses are the phone's own.
#[cfg(target_os = "ios")]
pub struct Announce { sd: *mut std::ffi::c_void }
// the registration is only ever deallocated (on drop), which DNSServiceRefDeallocate allows from any one thread
#[cfg(target_os = "ios")]
unsafe impl Send for Announce {}
#[cfg(target_os = "ios")]
unsafe impl Sync for Announce {}
#[cfg(target_os = "ios")]
extern "C" {
    fn DNSServiceRegister(sd: *mut *mut std::ffi::c_void, flags: u32, interface: u32, name: *const std::ffi::c_char, regtype: *const std::ffi::c_char,
        domain: *const std::ffi::c_char, host: *const std::ffi::c_char, port_be: u16, txt_len: u16, txt: *const std::ffi::c_void,
        callback: *const std::ffi::c_void, context: *mut std::ffi::c_void) -> i32;
    fn DNSServiceRefDeallocate(sd: *mut std::ffi::c_void);
}
#[cfg(target_os = "ios")]
impl Announce {
    pub fn start(name: &str, id: &str, port: u16, caps: &str) -> Result<Announce, String> {
        let cname = std::ffi::CString::new(name).map_err(|e| format!("bonjour: {e}"))?;
        let regtype = std::ffi::CString::new(SERVICE.trim_end_matches(".local.")).unwrap();
        let txt = txt_record(&txt_pairs(id, caps));
        let mut sd: *mut std::ffi::c_void = std::ptr::null_mut();
        // no callback: a name already taken is renamed by the system (kDNSServiceFlagNoAutoRename not set)
        let err = unsafe { DNSServiceRegister(&mut sd, 0, 0, cname.as_ptr(), regtype.as_ptr(), std::ptr::null(), std::ptr::null(), port.to_be(),
            txt.len() as u16, txt.as_ptr().cast(), std::ptr::null(), std::ptr::null_mut()) };
        if err != 0 || sd.is_null() { return Err(format!("bonjour: DNSServiceRegister error {err}")) }
        Ok(Announce { sd })
    }
}
#[cfg(target_os = "ios")]
impl Drop for Announce { fn drop(&mut self) { unsafe { DNSServiceRefDeallocate(self.sd) } } }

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

#[cfg(test)]
mod txt_tests {
    #[test]
    fn the_txt_record_is_length_prefixed() {
        assert_eq!(super::txt_record(&[("v", "1"), ("id", "pod-ab")]), b"\x03v=1\x09id=pod-ab".to_vec());
    }
}
