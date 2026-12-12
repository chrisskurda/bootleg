//! bootleg link protocol 1 (`contracts/link_protocol.md`): how a computer running bootleg and a player find each other
//! on the local network (mDNS), pair once with a code confirmed on the player, and talk over Noise XX (encrypted and
//! mutually authenticated). The player side (`accept`) and the computer side (`connect`) are both here, so the desktop
//! app vendors this crate instead of re-implementing it.
//!
//! Safety (bootleg-pod AGENTS.md): SAFE-POD-011 — only a confirmed pairing adds a peer; `Peers::add` is the only writer
//! and the player calls it only after the user pressed A; a computer refuses a known player whose key changed
//! (`check_player`). SAFE-POD-012 — `local_peer` refuses addresses outside the player's own subnets.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub mod discovery;

pub const VERSION: u32 = 1;
pub const DEFAULT_PORT: u16 = 8897;
const NOISE: &str = "Noise_XX_25519_ChaChaPoly_BLAKE2s";
const PROLOGUE: &[u8] = b"bootleg-link/1";
const MAX_FRAME: usize = 65535;
/// a chunk's plaintext: one flag byte + data, and Noise adds a 16-byte tag
const CHUNK: usize = MAX_FRAME - 16 - 1;
const MAX_MESSAGE: usize = 4 << 20;
/// binary messages (file data, spec §6) are sent in pieces of at most this
const MAX_BINARY: usize = 1 << 20;
const FLAG_LAST: u8 = 1;
const FLAG_BINARY: u8 = 2;

/// One whole message: JSON text, or binary data (spec §6, flag bit 1)
#[derive(Debug, Clone, PartialEq)]
pub enum Msg { Text(String), Bin(Vec<u8>) }
/// How long the player waits for the user to accept a pairing (spec §5)
pub const PAIR_WAIT: Duration = Duration::from_secs(60);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

fn b64() -> base64::engine::GeneralPurpose { base64::engine::general_purpose::STANDARD }
fn noise_err(e: snow::Error) -> String { format!("noise: {e}") }

/// Write a file and flush it before it is renamed into place, so a power loss doesn't leave an empty one. `private`:
/// readable by its owner only, from the moment it exists.
fn write_flushed(file: &Path, bytes: &[u8], private: bool) -> io::Result<()> {
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)] if private { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
    let mut f = o.open(file)?;
    // a leftover from an earlier try keeps its old mode; filesystems without modes (FAT) refuse, which is fine
    #[cfg(unix)] if private { use std::os::unix::fs::PermissionsExt; let _ = f.set_permissions(std::fs::Permissions::from_mode(0o600)); }
    #[cfg(not(unix))] let _ = private;
    f.write_all(bytes)?;
    f.sync_all()
}

// ------------------------------------------------------------------ identity and peers
/// A long-term X25519 key pair (spec §1).
#[derive(Clone)]
pub struct Identity { pub private: Vec<u8>, pub public: Vec<u8> }
impl Identity {
    pub fn generate() -> Result<Identity, String> {
        let k = snow::Builder::new(NOISE.parse().map_err(noise_err)?).generate_keypair().map_err(noise_err)?;
        Ok(Identity { private: k.private, public: k.public })
    }
    /// The player's key file (64 bytes: private, then public), made on first use with mode 0600.
    pub fn load_or_create(file: &Path) -> Result<Identity, String> {
        match std::fs::read(file) {
            Ok(b) if b.len() == 64 => return Ok(Identity { private: b[..32].to_vec(), public: b[32..].to_vec() }),
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            // a key that is there but can't be read now is not replaced: every pairing hangs on it
            Err(e) => return Err(format!("{}: {e}", file.display())),
        }
        let id = Identity::generate()?;
        if let Some(d) = file.parent() { std::fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        let tmp = file.with_extension("tmp");
        write_flushed(&tmp, &[id.private.as_slice(), id.public.as_slice()].concat(), true).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, file).map_err(|e| e.to_string())?;
        Ok(id)
    }
    pub fn public_b64(&self) -> String { use base64::Engine; b64().encode(&self.public) }
}

/// What each side says about itself in the handshake (spec §4).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hello { pub v: u32, pub id: String, pub name: String, pub app: String }
impl Hello { pub fn new(id: &str, name: &str, app: &str) -> Hello { Hello { v: VERSION, id: id.into(), name: name.into(), app: app.into() } } }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Peer { pub key: String, pub id: String, pub name: String, pub paired: u64 }

/// The paired peers (spec §1), kept in a JSON file (atomic writes).
#[derive(Debug, Default)]
pub struct Peers { file: Option<PathBuf>, pub list: Vec<Peer> }
impl Peers {
    pub fn load(file: Option<&Path>) -> Peers {
        let list = file.and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Peers { file: file.map(Path::to_path_buf), list }
    }
    pub fn known(&self, key: &[u8]) -> Option<&Peer> { use base64::Engine; let k = b64().encode(key); self.list.iter().find(|p| p.key == k) }
    pub fn by_id(&self, id: &str) -> Option<&Peer> { self.list.iter().find(|p| p.id == id) }
    /// Add a peer. Only ever called after the user confirmed the pairing code (SAFE-POD-011).
    pub fn add(&mut self, key: &[u8], hello: &Hello) -> Result<(), String> {
        use base64::Engine;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        self.list.retain(|p| p.key != b64().encode(key));
        self.list.push(Peer { key: b64().encode(key), id: hello.id.clone(), name: hello.name.clone(), paired: now });
        self.save()
    }
    pub fn forget(&mut self, id: &str) -> Result<(), String> { self.list.retain(|p| p.id != id); self.save() }
    fn save(&self) -> Result<(), String> {
        let Some(f) = &self.file else { return Ok(()) };
        if let Some(d) = f.parent() { std::fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        let tmp = f.with_extension("tmp");
        write_flushed(&tmp, &serde_json::to_vec_pretty(&self.list).unwrap_or_default(), false).and_then(|_| std::fs::rename(&tmp, f)).map_err(|e| e.to_string())
    }
}

/// The pairing code both screens show (spec §5): the first four bytes of the handshake hash, mod 1,000,000.
pub fn pairing_code(hash: &[u8]) -> String {
    let n = u32::from_be_bytes([hash[0], hash[1], hash[2], hash[3]]) % 1_000_000;
    format!("{:03} {:03}", n / 1000, n % 1000)
}

// ------------------------------------------------------------------ what the link runs over
/// A byte stream the link runs over: a TCP connection on the network, or a USB cable (Android Open Accessory: the
/// player's accessory file, the computer's bulk endpoints). Spec §3a.
pub trait Stream: Read + Write + Send {
    /// A second handle on the same stream (the reader and the writer run on different threads)
    fn try_clone(&self) -> io::Result<Box<dyn Stream>>;
    /// None: block until data comes
    fn set_read_timeout(&self, t: Option<Duration>) -> io::Result<()>;
    /// Close both directions, so a blocked read returns (where the stream can)
    fn shutdown(&self);
}
impl Stream for TcpStream {
    fn try_clone(&self) -> io::Result<Box<dyn Stream>> { Ok(Box::new(TcpStream::try_clone(self)?)) }
    fn set_read_timeout(&self, t: Option<Duration>) -> io::Result<()> { TcpStream::set_read_timeout(self, t) }
    fn shutdown(&self) { let _ = TcpStream::shutdown(self, std::net::Shutdown::Both); }
}

// ------------------------------------------------------------------ frames and the encrypted connection
fn write_frame(s: &mut dyn Stream, b: &[u8]) -> io::Result<()> {
    // one write per frame: a USB transfer per frame, not one for the length and one for the rest
    let mut v = Vec::with_capacity(b.len() + 2); v.extend_from_slice(&(b.len() as u16).to_be_bytes()); v.extend_from_slice(b);
    s.write_all(&v)?; s.flush()
}
/// A zero-length frame: the sender ends this session; the stream stays open for the next one (a USB cable, §3a). A
/// Noise frame is never empty, so it can't be mistaken for one.
pub const END_OF_SESSION: [u8; 2] = [0, 0];
/// A handshake's first message from the other side: an end of session left over from the previous session on a cable
/// is skipped. (Later in a handshake an end of session aborts it: the computer starting over, §3a.)
fn read_hs_frame(s: &mut dyn Stream) -> io::Result<Vec<u8>> {
    loop { match read_frame(s) { Err(e) if e.kind() == io::ErrorKind::UnexpectedEof && e.to_string().contains("ended the session") => continue, r => return r } }
}
fn read_frame(s: &mut dyn Stream) -> io::Result<Vec<u8>> {
    let mut n = [0u8; 2]; s.read_exact(&mut n)?;
    if n == END_OF_SESSION { return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the other side ended the session")) }
    let mut b = vec![0u8; u16::from_be_bytes(n) as usize]; s.read_exact(&mut b)?; Ok(b)
}

/// An established link: whole JSON messages in, whole messages out, chunked into Noise transport frames (spec §6).
/// Each direction counts its own nonces, so `split` gives a reader and a writer for two threads (a blocking reader never
/// holds up sending, and never loses half a frame to a read timeout). A replayed or reordered frame fails to decrypt.
pub struct Conn { reader: Reader, writer: Writer }
pub struct Reader { stream: Box<dyn Stream>, state: std::sync::Arc<snow::StatelessTransportState>, nonce: u64, partial: Vec<u8>, binary: bool }
pub struct Writer { stream: Box<dyn Stream>, state: std::sync::Arc<snow::StatelessTransportState>, nonce: u64 }
impl Writer {
    pub fn send(&mut self, msg: &str) -> io::Result<()> { self.send_flagged(msg.as_bytes(), 0) }
    /// A binary message (file data); at most MAX_BINARY bytes each
    pub fn send_bytes(&mut self, data: &[u8]) -> io::Result<()> {
        if data.len() > MAX_BINARY { return Err(io::Error::new(io::ErrorKind::InvalidInput, "binary message too large")) }
        self.send_flagged(data, FLAG_BINARY)
    }
    fn send_flagged(&mut self, bytes: &[u8], kind: u8) -> io::Result<()> {
        let mut buf = vec![0u8; MAX_FRAME];
        if bytes.is_empty() { return self.chunk(&[FLAG_LAST | kind], &mut buf) }
        let mut chunks = bytes.chunks(CHUNK).peekable();
        while let Some(c) = chunks.next() {
            let mut plain = Vec::with_capacity(c.len() + 1); plain.push(if chunks.peek().is_none() { FLAG_LAST } else { 0 } | kind); plain.extend_from_slice(c);
            self.chunk(&plain, &mut buf)?;
        }
        Ok(())
    }
    fn chunk(&mut self, plain: &[u8], buf: &mut [u8]) -> io::Result<()> {
        let n = self.state.write_message(self.nonce, plain, buf).map_err(|e| io::Error::other(noise_err(e)))?;
        self.nonce += 1;
        write_frame(&mut *self.stream, &buf[..n])
    }
    /// Close both directions (the reader's blocking read returns).
    pub fn shutdown(&self) { self.stream.shutdown() }
}
impl Reader {
    /// The next whole JSON message (blocks); a binary message here is an error
    pub fn recv(&mut self) -> io::Result<String> {
        match self.recv_msg()? { Msg::Text(t) => Ok(t), Msg::Bin(_) => Err(io::Error::new(io::ErrorKind::InvalidData, "binary message where JSON was expected")) }
    }
    /// The next whole message, JSON or binary (blocks).
    pub fn recv_msg(&mut self) -> io::Result<Msg> {
        loop {
            let frame = read_frame(&mut *self.stream)?;
            let mut plain = vec![0u8; frame.len()];
            let n = self.state.read_message(self.nonce, &frame, &mut plain).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, noise_err(e)))?;
            self.nonce += 1;
            if n == 0 { return Err(io::Error::new(io::ErrorKind::InvalidData, "empty chunk")) }
            let flag = plain[0];
            if self.partial.is_empty() { self.binary = flag & FLAG_BINARY != 0 } else if (flag & FLAG_BINARY != 0) != self.binary { return Err(io::Error::new(io::ErrorKind::InvalidData, "message kind changed mid-message")) }
            self.partial.extend_from_slice(&plain[1..n]);
            if self.partial.len() > if self.binary { MAX_BINARY } else { MAX_MESSAGE } { return Err(io::Error::new(io::ErrorKind::InvalidData, "message too large")) }
            if flag & FLAG_LAST != 0 {
                let m = std::mem::take(&mut self.partial);
                return if self.binary { Ok(Msg::Bin(m)) } else { String::from_utf8(m).map(Msg::Text).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e)) };
            }
        }
    }
}
impl Conn {
    pub fn send(&mut self, msg: &str) -> io::Result<()> { self.writer.send(msg) }
    pub fn recv(&mut self) -> io::Result<String> { self.reader.recv() }
    pub fn recv_msg(&mut self) -> io::Result<Msg> { self.reader.recv_msg() }
    pub fn send_bytes(&mut self, data: &[u8]) -> io::Result<()> { self.writer.send_bytes(data) }
    pub fn split(self) -> (Reader, Writer) { (self.reader, self.writer) }
    pub fn set_read_timeout(&self, t: Option<Duration>) { let _ = self.reader.stream.set_read_timeout(t); }
    pub fn try_clone_stream(&self) -> io::Result<Box<dyn Stream>> { self.writer.stream.try_clone() }
}

/// A finished handshake: the connection, who is on the other end (key and hello), and the pairing code.
pub struct Handshaken {
    pub conn: Conn, pub peer_key: Vec<u8>, pub peer: Hello, pub code: String,
    /// The code was made with both sides' committed nonces (spec §5, revision 1.3): a person in the middle can't make two
    /// codes match. False with a peer from before: its code can be forced, so a **new** peer must not be paired on it.
    pub committed: bool,
}

// ---- the pairing code's commitment (spec §5, revision 1.3, 2026-12-11) ----
// Noise XX alone lets a person in the middle try ephemeral keys until the two handshake hashes give the same six digits
// (about a million tries). So each side commits to a random nonce before the handshake keys are fixed (a hash of it, in the
// first and second messages), reveals it once both have committed (third message; then the player's first transport message),
// and the code is made from the handshake hash and both nonces. What the middle man does not know when it must choose, it
// can't match.
const COMMIT_LABEL: &[u8] = b"bootleg-link/commit/1";
const CODE_LABEL: &[u8] = b"bootleg-link/code/1";
fn blake(parts: &[&[u8]]) -> Result<Vec<u8>, String> {
    use snow::resolvers::{CryptoResolver, DefaultResolver};
    let mut h = DefaultResolver.resolve_hash(&snow::params::HashChoice::Blake2s).ok_or("no hash")?;
    for p in parts { h.input(p) }
    let mut out = vec![0u8; h.hash_len()]; h.result(&mut out); Ok(out)
}
fn commit_of(nonce: &[u8]) -> Result<Vec<u8>, String> { blake(&[COMMIT_LABEL, nonce]) }
fn fresh_nonce() -> Result<Vec<u8>, String> { Ok(builder()?.generate_keypair().map_err(noise_err)?.private) }
fn code_of(hash: &[u8], initiator: &[u8], responder: &[u8]) -> Result<String, String> { Ok(pairing_code(&blake(&[CODE_LABEL, hash, initiator, responder])?)) }
fn b64_field(v: &serde_json::Value, key: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    v.get(key).and_then(|x| x.as_str()).and_then(|x| b64().decode(x).ok()).filter(|b| b.len() == 32)
}
/// A hello with one more field (the commitment in the player's, the nonce in the computer's)
fn hello_with(hello: &Hello, key: &str, value: &[u8]) -> Vec<u8> {
    use base64::Engine;
    let mut v = serde_json::to_value(hello).unwrap_or_default();
    if let Some(o) = v.as_object_mut() { o.insert(key.into(), serde_json::Value::String(b64().encode(value))); }
    serde_json::to_vec(&v).unwrap_or_default()
}
/// The first transport message of a player that committed: its nonce
fn reveal_message(nonce: &[u8]) -> String { use base64::Engine; serde_json::json!({ "reveal": b64().encode(nonce) }).to_string() }

fn builder() -> Result<snow::Builder<'static>, String> {
    snow::Builder::new(NOISE.parse().map_err(noise_err)?).prologue(PROLOGUE).map_err(noise_err)
}
/// The state of a handshake that is over, before the code is settled
struct Done { hs: snow::HandshakeState, stream: Box<dyn Stream>, peer: Hello }
fn finish(done: Done, code: impl FnOnce(&mut Conn, &[u8]) -> Result<(String, bool), String>) -> Result<Handshaken, String> {
    let Done { hs, stream, peer } = done;
    let hash = hs.get_handshake_hash().to_vec();
    let peer_key = hs.get_remote_static().ok_or("no remote key")?.to_vec();
    let state = std::sync::Arc::new(hs.into_stateless_transport_mode().map_err(noise_err)?);
    stream.set_read_timeout(None).ok();
    let reader = Reader { stream: stream.try_clone().map_err(|e| e.to_string())?, state: state.clone(), nonce: 0, partial: vec![], binary: false };
    let mut conn = Conn { reader, writer: Writer { stream, state, nonce: 0 } };
    let (code, committed) = code(&mut conn, &hash)?;
    Ok(Handshaken { conn, peer_key, peer, code, committed })
}
fn hello_of(b: &[u8]) -> Result<Hello, String> { serde_json::from_slice(b).map_err(|e| format!("bad hello: {e}")) }

/// Player side: run the Noise XX handshake as responder (after `local_peer` said yes). Pairing is decided by the caller.
pub fn accept(stream: TcpStream, me: &Identity, hello: &Hello) -> Result<Handshaken, String> {
    stream.set_nodelay(true).ok();
    accept_stream(Box::new(stream), me, hello)
}
/// `accept` over any stream (a USB cable: spec §3a)
pub fn accept_stream(mut stream: Box<dyn Stream>, me: &Identity, hello: &Hello) -> Result<Handshaken, String> {
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT)).ok();
    let mut hs = builder()?.local_private_key(&me.private).map_err(noise_err)?.build_responder().map_err(noise_err)?;
    let (mut buf, mut payload) = (vec![0u8; MAX_FRAME], vec![0u8; MAX_FRAME]);
    // message 1 carries the computer's commitment (32 bytes); a computer from before sends nothing
    let m1 = read_hs_frame(&mut *stream).map_err(|e| e.to_string())?; let p1 = hs.read_message(&m1, &mut payload).map_err(noise_err)?;
    let their_commit = (p1 == 32).then(|| payload[..32].to_vec());
    let nonce = fresh_nonce()?;
    let m2 = match &their_commit { Some(_) => hello_with(hello, "commit", &commit_of(&nonce)?), None => serde_json::to_vec(hello).unwrap_or_default() };
    let n = hs.write_message(&m2, &mut buf).map_err(noise_err)?; write_frame(&mut *stream, &buf[..n]).map_err(|e| e.to_string())?;
    let m3 = read_frame(&mut *stream).map_err(|e| e.to_string())?; let p = hs.read_message(&m3, &mut payload).map_err(noise_err)?;
    let peer = hello_of(&payload[..p])?;
    let theirs = if their_commit.is_some() {
        let v: serde_json::Value = serde_json::from_slice(&payload[..p]).map_err(|e| format!("bad hello: {e}"))?;
        let n_i = b64_field(&v, "nonce").ok_or("the computer committed to a nonce and never revealed it")?;
        if Some(commit_of(&n_i)?) != their_commit { return Err("the computer's nonce is not the one it committed to".into()) }
        Some(n_i)
    } else { None };
    finish(Done { hs, stream, peer }, |conn, hash| match &theirs {
        Some(n_i) => { conn.send(&reveal_message(&nonce)).map_err(|e| e.to_string())?; Ok((code_of(hash, n_i, &nonce)?, true)) }
        None => Ok((pairing_code(hash), false)),
    })
}
/// Computer side: connect and run the handshake as initiator. Then read the player's `{"ok":…}` (it may wait for a pairing press).
pub fn connect(addr: SocketAddr, me: &Identity, hello: &Hello) -> Result<Handshaken, String> {
    let stream = TcpStream::connect_timeout(&addr, HANDSHAKE_TIMEOUT).map_err(|e| format!("{addr}: {e}"))?;
    stream.set_nodelay(true).ok();
    connect_stream(Box::new(stream), me, hello)
}
/// `connect` over any stream (a USB cable: spec §3a)
pub fn connect_stream(mut stream: Box<dyn Stream>, me: &Identity, hello: &Hello) -> Result<Handshaken, String> {
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT)).ok();
    let mut hs = builder()?.local_private_key(&me.private).map_err(noise_err)?.build_initiator().map_err(noise_err)?;
    let (mut buf, mut payload) = (vec![0u8; MAX_FRAME], vec![0u8; MAX_FRAME]);
    // message 1 commits to a nonce before the player's keys are known
    let nonce = fresh_nonce()?;
    let n = hs.write_message(&commit_of(&nonce)?, &mut buf).map_err(noise_err)?; write_frame(&mut *stream, &buf[..n]).map_err(|e| e.to_string())?;
    let m2 = read_hs_frame(&mut *stream).map_err(|e| e.to_string())?; let p = hs.read_message(&m2, &mut payload).map_err(noise_err)?;
    let peer = hello_of(&payload[..p])?;
    // a player that committed answers with the commitment; one from before doesn't, and then no nonce is sent for it to ignore
    let their_commit = b64_field(&serde_json::from_slice::<serde_json::Value>(&payload[..p]).unwrap_or_default(), "commit");
    let m3 = if their_commit.is_some() { hello_with(hello, "nonce", &nonce) } else { serde_json::to_vec(hello).unwrap_or_default() };
    let n = hs.write_message(&m3, &mut buf).map_err(noise_err)?; write_frame(&mut *stream, &buf[..n]).map_err(|e| e.to_string())?;
    finish(Done { hs, stream, peer }, |conn, hash| match &their_commit {
        Some(c) => {
            // the player's first message reveals its nonce
            conn.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
            let first = conn.recv().map_err(|e| format!("the player did not reveal its nonce: {e}"))?;
            conn.set_read_timeout(None);
            let v: serde_json::Value = serde_json::from_str(&first).map_err(|e| format!("bad reveal: {e}"))?;
            let n_r = b64_field(&v, "reveal").ok_or("the player committed to a nonce and never revealed it")?;
            if &commit_of(&n_r)? != c { return Err("the player's nonce is not the one it committed to".into()) }
            Ok((code_of(hash, &nonce, &n_r)?, true))
        }
        None => Ok((pairing_code(hash), false)),
    })
}
/// Computer side, before trusting a player: a player id paired before must show the same key (spec §5). Never replaced silently.
pub fn check_player(peers: &Peers, h: &Handshaken) -> Result<bool, String> {
    use base64::Engine;
    match peers.by_id(&h.peer.id) {
        Some(p) if p.key == b64().encode(&h.peer_key) => Ok(true),
        Some(_) => Err(format!("{}: this player's key changed; forget it and pair again if that is expected", h.peer.name)),
        None => Ok(false),
    }
}

/// The player's answer after the handshake (spec §5)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Verdict { pub ok: bool, #[serde(default, skip_serializing_if = "std::ops::Not::not")] pub paired: bool, #[serde(default, skip_serializing_if = "Option::is_none")] pub reason: Option<String> }
impl Verdict {
    pub fn ok() -> Verdict { Verdict { ok: true, paired: false, reason: None } }
    pub fn paired() -> Verdict { Verdict { ok: true, paired: true, reason: None } }
    pub fn no(reason: &str) -> Verdict { Verdict { ok: false, paired: false, reason: Some(reason.into()) } }
}

// ------------------------------------------------------------------ the listener and its guards
/// Bind the player's port: 8897 when free, else any free port (it is announced either way).
pub fn listen() -> io::Result<TcpListener> { TcpListener::bind(("0.0.0.0", DEFAULT_PORT)).or_else(|_| TcpListener::bind(("0.0.0.0", 0))) }

/// Is `ip` inside one of these networks (address, netmask)? Loopback always is.
pub fn in_subnets(ip: IpAddr, nets: &[(IpAddr, IpAddr)]) -> bool {
    if ip.is_loopback() { return true }
    let ip = match ip { IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(IpAddr::V6(v6)), v => v };
    // a /0 mask (some tunnel interfaces report one) would let every address in, so it matches nothing
    nets.iter().filter(|(_, mask)| !mask.is_unspecified()).any(|(net, mask)| match (ip, net, mask) {
        (IpAddr::V4(a), IpAddr::V4(n), IpAddr::V4(m)) => u32::from(a) & u32::from(*m) == u32::from(*n) & u32::from(*m),
        (IpAddr::V6(a), IpAddr::V6(n), IpAddr::V6(m)) => u128::from(a) & u128::from(*m) == u128::from(*n) & u128::from(*m),
        _ => false,
    })
}
/// SAFE-POD-012: the peer must be on one of this machine's own local networks (spec §3). Fails closed when interfaces can't be read.
pub fn local_peer(ip: IpAddr) -> bool {
    let nets: Vec<(IpAddr, IpAddr)> = match if_addrs::get_if_addrs() {
        Ok(v) => v.into_iter().map(|i| match i.addr { if_addrs::IfAddr::V4(a) => (IpAddr::V4(a.ip), IpAddr::V4(a.netmask)), if_addrs::IfAddr::V6(a) => (IpAddr::V6(a.ip), IpAddr::V6(a.netmask)) }).collect(),
        Err(_) => vec![],
    };
    in_subnets(ip, &nets)
}

/// A private address (10/8, 172.16/12, 192.168/16, IPv6 unique-local fc00::/7) or loopback: never one on the
/// public internet.
pub fn private_peer(ip: IpAddr) -> bool {
    let ip = match ip { IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(IpAddr::V6(v6)), v => v };
    match ip {
        IpAddr::V4(a) => a.is_private() || a.is_loopback(),
        IpAddr::V6(a) => a.is_loopback() || (a.segments()[0] & 0xfe00) == 0xfc00,
    }
}

/// A network the person allowed beyond the device's own (SAFE-POD-012, amended 2026-12-01), written `address/prefix`:
/// an IPv4 /16 to /32 or an IPv6 /48 to /128, inside the private ranges (`private_peer`). Returns (network, netmask)
/// for `in_subnets`; None for anything wider, malformed or public.
pub fn private_net(s: &str) -> Option<(IpAddr, IpAddr)> {
    let (a, p) = s.trim().split_once('/')?;
    let (ip, p): (IpAddr, u32) = (a.parse().ok()?, p.parse().ok()?);
    let net = match ip {
        IpAddr::V4(v) if (16..=32).contains(&p) => { let m = u32::MAX.checked_shl(32 - p).unwrap_or(0); (IpAddr::V4((u32::from(v) & m).into()), IpAddr::V4(m.into())) }
        IpAddr::V6(v) if (48..=128).contains(&p) => { let m = u128::MAX.checked_shl(128 - p).unwrap_or(0); (IpAddr::V6((u128::from(v) & m).into()), IpAddr::V6(m.into())) }
        _ => return None,
    };
    private_peer(net.0).then_some(net)
}
/// `ip`'s network at this prefix length, written as `private_net` reads it (e.g. 10.32.82.54, 24 → "10.32.82.0/24")
pub fn net_of(ip: IpAddr, prefix: u32) -> String {
    match ip {
        IpAddr::V4(v) => { let m = u32::MAX.checked_shl(32 - prefix.min(32)).unwrap_or(0); format!("{}/{}", std::net::Ipv4Addr::from(u32::from(v) & m), prefix.min(32)) }
        IpAddr::V6(v) => { let m = u128::MAX.checked_shl(128 - prefix.min(128)).unwrap_or(0); format!("{}/{}", std::net::Ipv6Addr::from(u128::from(v) & m), prefix.min(128)) }
    }
}

/// Pairing prompts: one at a time, and an address refused three times in a minute is ignored for five (spec §5).
const REFUSALS: usize = 3;
const REFUSALS_WINDOW: Duration = Duration::from_secs(60);
const BLOCK_FOR: Duration = Duration::from_secs(300);
#[derive(Default)]
pub struct Gate { refused: HashMap<IpAddr, Vec<Instant>> }
impl Gate {
    pub fn allows(&mut self, ip: IpAddr) -> bool {
        let v = self.refused.entry(ip).or_default();
        v.retain(|t| t.elapsed() < BLOCK_FOR + REFUSALS_WINDOW);
        // blocked while any three refusals fell within one minute and the third is under five minutes old
        !v.windows(REFUSALS).any(|w| w[REFUSALS - 1].duration_since(w[0]) <= REFUSALS_WINDOW && w[REFUSALS - 1].elapsed() < BLOCK_FOR)
    }
    pub fn refused(&mut self, ip: IpAddr) { self.refused.entry(ip).or_default().push(Instant::now()) }
}

pub mod usb;

#[cfg(test)]
mod tests;
