// A simulated Rio Karma (plugin spec §7): a PEARL server on the loopback interface, serving files and their details
// from memory. The Rust tests, the plugin's example (`cargo run --example sim`) and the desktop self-test use it. It
// answers BUSY before long answers as the real one does, wants the password when one is set, refuses reads without the
// lock, and counts every command that could change a real player, so tests can prove none is ever sent.
use crate::pearl::*;
use md5::{Digest, Md5};
use std::{
    io::{self, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    sync::{Arc, Mutex},
    thread,
};

pub struct SimFile { pub fid: u32, pub props: Vec<(String, Vec<u8>)>, pub data: Vec<u8> }
#[derive(Default, Clone, Debug)]
pub struct Stats { pub connections: u32, pub reads: u32, pub bytes: u64, pub writes: u32, pub write_locks: u32, pub locks: u32, pub unlocks: u32, pub hangups: u32, pub busy: u32 }
pub struct Sim { pub name: String, pub password: String, pub generation: u32, pub files: Vec<SimFile>, pub stats: Mutex<Stats> }

fn le(v: u32) -> [u8; 4] { v.to_le_bytes() }
fn pad(mut b: Vec<u8>) -> Vec<u8> { b.push(0); while b.len() % 4 != 0 { b.push(0); } b }

impl Sim {
    pub fn new(name: &str, password: &str) -> Self { Sim { name: name.into(), password: password.into(), generation: 5, files: vec![], stats: Mutex::new(Stats::default()) } }
    /// A tune: its details and its bytes. `fid`s are multiples of 16, as on the Karma.
    pub fn tune(&mut self, fid: u32, props: &[(&str, &str)], data: Vec<u8>) {
        let mut p: Vec<(String, Vec<u8>)> = vec![("fid".into(), fid.to_string().into_bytes()), ("type".into(), b"tune".to_vec()), ("length".into(), data.len().to_string().into_bytes())];
        p.extend(props.iter().map(|(k, v)| (k.to_string(), v.as_bytes().to_vec()))); self.files.push(SimFile { fid, props: p, data });
    }
    /// A playlist of these fids (each with fid_generation 1), in the Karma's own binary form, escaped.
    pub fn playlist(&mut self, fid: u32, title: &str, fids: &[u32]) {
        let mut bin = le(767).to_vec(); for f in fids { bin.extend_from_slice(&le(*f)); bin.extend_from_slice(&le(1)); }
        self.files.push(SimFile { fid, props: vec![("fid".into(), fid.to_string().into_bytes()), ("type".into(), b"playlist".to_vec()), ("title".into(), title.as_bytes().to_vec()), ("playlist".into(), escape(&bin))], data: vec![] });
    }
    pub fn details_text(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for f in &self.files { for (k, v) in &f.props { out.extend_from_slice(k.as_bytes()); out.push(b'='); out.extend_from_slice(v); out.push(b'\n'); } out.push(b'\n'); }
        out
    }
    pub fn stats(&self) -> Stats { self.stats.lock().unwrap().clone() }
    fn count(&self, f: impl FnOnce(&mut Stats)) { f(&mut self.stats.lock().unwrap()); }
}

/// Starts the simulator on 127.0.0.1 (a free port) and returns its address.
pub fn start(sim: Arc<Sim>) -> io::Result<SocketAddr> {
    let l = TcpListener::bind("127.0.0.1:0")?; let addr = l.local_addr()?;
    thread::spawn(move || for s in l.incoming().flatten() { let sim = sim.clone(); thread::spawn(move || { let _ = serve(s, &sim); }); });
    Ok(addr)
}

fn serve(mut s: TcpStream, sim: &Sim) -> io::Result<()> {
    sim.count(|st| st.connections += 1);
    let salt: [u8; 16] = *b"karma-salt-12345"; let (mut authed, mut locked) = (sim.password.is_empty(), false);
    let reply = |s: &mut TcpStream, cmd: u32, body: &[u8]| -> io::Result<()> { let mut m = MAGIC.to_vec(); m.extend_from_slice(&le(cmd)); m.extend_from_slice(body); s.write_all(&m) };
    let arg = |s: &mut TcpStream, n: usize| -> io::Result<Vec<u8>> { let mut b = vec![0; n]; s.read_exact(&mut b)?; Ok(b) };
    loop {
        let mut h = [0u8; 8]; if s.read_exact(&mut h).is_err() { return Ok(()); }
        if h[..4] != MAGIC { return Ok(()); }
        let cmd = u32::from_le_bytes([h[4], h[5], h[6], h[7]]);
        match cmd {
            VERSION => { arg(&mut s, 8)?; reply(&mut s, VERSION, &[le(1), le(0)].concat())?; }
            SALT => reply(&mut s, SALT, &salt)?,
            AUTHENTICATE => {
                let got = arg(&mut s, 16)?; let mut m = Md5::new(); m.update(salt); m.update(sim.password.as_bytes());
                authed = got == m.finalize().as_slice(); reply(&mut s, AUTHENTICATE, &[le(if authed { 0 } else { 1 }), le(if authed { 1 } else { 0 })].concat())?;
            }
            DEVICE_DETAILS => { let mut b = vec![0u8; 64]; b[..sim.name.len().min(31)].copy_from_slice(&sim.name.as_bytes()[..sim.name.len().min(31)]); b[32..36].copy_from_slice(b"1.68"); b.extend_from_slice(&le(1)); reply(&mut s, DEVICE_DETAILS, &b)?; }
            STORAGE_DETAILS => { arg(&mut s, 4)?; let used: u64 = sim.files.iter().map(|f| f.data.len() as u64).sum(); let mut b = le(0).to_vec(); b.extend_from_slice(&le(sim.files.len() as u32)); b.extend_from_slice(&(20u64 << 30).to_le_bytes()); b.extend_from_slice(&((20u64 << 30) - used).to_le_bytes()); b.extend_from_slice(&le(sim.files.iter().map(|f| f.fid).max().unwrap_or(0))); reply(&mut s, STORAGE_DETAILS, &b)?; }
            DEVICE_SETTINGS => { let t = format!("device_generation={}\nname={}\n", sim.generation, sim.name); reply(&mut s, DEVICE_SETTINGS, &[le(0).to_vec(), pad(t.into_bytes())].concat())?; }
            REQUEST_IO_LOCK => { let ty = u32::from_le_bytes(arg(&mut s, 4)?.try_into().unwrap()); if ty != LOCK_READ { sim.count(|st| st.write_locks += 1); } let ok = authed && ty == LOCK_READ; if ok { locked = true; sim.count(|st| st.locks += 1); } reply(&mut s, REQUEST_IO_LOCK, &le(if ok { 0 } else { 1 }))?; }
            RELEASE_IO_LOCK => { locked = false; sim.count(|st| st.unlocks += 1); reply(&mut s, RELEASE_IO_LOCK, &le(0))?; }
            ALL_FILE_DETAILS => {
                sim.count(|st| st.busy += 1); reply(&mut s, BUSY, &[le(1), le(2)].concat())?;      // "working on it", as the real one says before long answers
                if !locked { reply(&mut s, ALL_FILE_DETAILS, &le(1))?; continue; }
                reply(&mut s, ALL_FILE_DETAILS, &[le(0).to_vec(), pad(sim.details_text())].concat())?;
            }
            FILE_DETAILS => { let fid = u32::from_le_bytes(arg(&mut s, 4)?.try_into().unwrap()); match sim.files.iter().find(|f| f.fid == fid) { Some(f) if locked => { let mut t = Vec::new(); for (k, v) in &f.props { t.extend_from_slice(k.as_bytes()); t.push(b'='); t.extend_from_slice(v); t.push(b'\n'); } reply(&mut s, FILE_DETAILS, &[le(0).to_vec(), pad(t)].concat())?; } _ => reply(&mut s, FILE_DETAILS, &le(1))?, } }
            READ_FILE_CHUNK => {
                let a = arg(&mut s, 20)?; let off = u64::from_le_bytes(a[0..8].try_into().unwrap()); let size = u64::from_le_bytes(a[8..16].try_into().unwrap()); let fid = u32::from_le_bytes(a[16..20].try_into().unwrap());
                let file = sim.files.iter().find(|f| f.fid == fid);
                let Some(f) = file.filter(|_| locked) else { reply(&mut s, READ_FILE_CHUNK, &[0u64.to_le_bytes().to_vec(), le(1).to_vec()].concat())?; continue; };
                let start = (off as usize).min(f.data.len()); let end = (start + size as usize).min(f.data.len()); let mut d = f.data[start..end].to_vec(); let real = d.len() as u64; while d.len() % 4 != 0 { d.push(0); }
                sim.count(|st| { st.reads += 1; st.bytes += real; });
                reply(&mut s, READ_FILE_CHUNK, &[real.to_le_bytes().to_vec(), le(0).to_vec(), d, le(0).to_vec()].concat())?;
            }
            HANGUP => { sim.count(|st| st.hangups += 1); reply(&mut s, HANGUP, &le(0))?; return Ok(()); }
            _ => { sim.count(|st| st.writes += 1); return Ok(()); }      // anything that could change a player: counted, and the connection dropped
        }
    }
}
