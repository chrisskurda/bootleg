// Finding services on this network by name (Bonjour / mDNS), for plugins: `api.net.browse('_daap._tcp')` lists the
// iTunes shares here (plugins/daap). Read-only: this only listens for answers to a query; nothing is announced.
use mdns_sd::{ServiceDaemon, ServiceEvent};
use serde::Serialize;
use std::{collections::BTreeMap, time::{Duration, Instant}};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Found { pub name: String, pub host: String, pub addrs: Vec<String>, pub port: u16, pub txt: BTreeMap<String, String> }

/// A service type a plugin may ask for: `_name._tcp` or `_name._udp`, letters, digits and hyphens.
pub fn valid_type(t: &str) -> bool {
    let Some(rest) = t.strip_prefix('_') else { return false };
    let Some((name, proto)) = rest.rsplit_once("._") else { return false };
    (proto == "tcp" || proto == "udp") && (1..=15).contains(&name.len()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub fn browse(service: &str, wait: Duration) -> Result<Vec<Found>, String> {
    if !valid_type(service) { return Err(format!("not a service type: {service:?}")); }
    let full = format!("{service}.local.");
    let daemon = ServiceDaemon::new().map_err(|e| format!("mdns: {e}"))?;
    let rx = daemon.browse(&full).map_err(|e| format!("mdns: {e}"))?;
    let (t0, mut out): (Instant, Vec<Found>) = (Instant::now(), vec![]);
    while let Some(left) = wait.checked_sub(t0.elapsed()) {
        match rx.recv_timeout(left) {
            Ok(ServiceEvent::ServiceResolved(s)) => {
                let name = mdns_sd::instance_name_unescaped(s.get_fullname()).trim_end_matches(&format!(".{full}")).to_string();
                let txt = s.get_properties().iter().map(|p| (p.key().to_string(), p.val_str().to_string())).collect();
                let mut addrs: Vec<String> = s.get_addresses_v4().into_iter().map(|a| a.to_string()).collect(); addrs.sort();
                let f = Found { name, host: s.get_hostname().trim_end_matches('.').to_string(), addrs, port: s.get_port(), txt };
                if let Some(o) = out.iter_mut().find(|o| o.name == f.name) { *o = f; } else { out.push(f); }
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = daemon.stop_browse(&full); let _ = daemon.shutdown();
    Ok(out)
}

#[tauri::command]
pub async fn mdns_browse(service: String, secs: Option<u64>) -> Result<Vec<Found>, String> {
    let wait = Duration::from_secs(secs.unwrap_or(3).clamp(1, 10));
    tauri::async_runtime::spawn_blocking(move || browse(&service, wait)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_plain_service_types_are_browsed() {
        for ok in ["_daap._tcp", "_http._tcp", "_bootleg-link._tcp", "_x._udp"] { assert!(super::valid_type(ok), "{ok}"); }
        for bad in ["daap._tcp", "_daap._sctp", "_daap", "_._tcp", "_da ap._tcp", "_daap._tcp.local.", "_waytoolongservicename._tcp"] { assert!(!super::valid_type(bad), "{bad}"); }
    }
}
