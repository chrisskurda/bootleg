// PEARL, the Rio Karma's network protocol (TCP port 8302 on its Ethernet dock): the read-only half.
//
// Written from the protocol as Cliff Biffle documented it ("Pearl") and as libkarma (Frank Zschockelt and others, GPL)
// implements it; no code is copied. The facts:
//   * every message starts with the signature 52 69 C5 8D ("Ri" + 0xC58D) and a 32-bit command number;
//   * numbers are little-endian; every message is padded to a multiple of 4 bytes;
//   * the Karma may answer BUSY (command 2, two 32-bit numbers) any number of times before the real answer;
//   * sign-in: the Karma sends a 16-byte salt; the client sends MD5(salt ‖ password) and gets a status and its rights;
//   * file details are `key=value` lines, a blank line between files, the whole text NUL-terminated and padded;
//   * a file is read in chunks: offset, size and file id in; the real size, a status, the bytes (padded), a status out.
//
// Only reading is possible here: `send` refuses every command that could change the player (SAFE-BOOTLEG-018), and the
// lock can only be taken for reading.
use md5::{Digest, Md5};
use std::io::{self, Read, Write};

pub const PORT: u16 = 8302;
pub const MAGIC: [u8; 4] = [0x52, 0x69, 0xC5, 0x8D];

pub const VERSION: u32 = 0;
pub const NAK: u32 = 1;
pub const BUSY: u32 = 2;
pub const SALT: u32 = 3;
pub const AUTHENTICATE: u32 = 4;
pub const DEVICE_DETAILS: u32 = 5;
pub const STORAGE_DETAILS: u32 = 6;
pub const DEVICE_SETTINGS: u32 = 7;
pub const UPDATE_DEVICE_SETTINGS: u32 = 8;
pub const REQUEST_IO_LOCK: u32 = 9;
pub const RELEASE_IO_LOCK: u32 = 10;
pub const PREPARE: u32 = 11;
pub const WRITE_FILE_CHUNK: u32 = 12;
pub const ALL_FILE_DETAILS: u32 = 13;
pub const FILE_DETAILS: u32 = 14;
pub const UPDATE_FILE_DETAILS: u32 = 15;
pub const READ_FILE_CHUNK: u32 = 16;
pub const DELETE_FILE: u32 = 17;
pub const FORMAT_STORAGE: u32 = 18;
pub const HANGUP: u32 = 19;
pub const DEVICE_OPERATION: u32 = 20;
/// The lock types: reading lets the Karma go on playing; writing (never taken here) stops it.
pub const LOCK_READ: u32 = 0;
pub const LOCK_WRITE: u32 = 1;

/// The commands this client may send. Anything else (settings, prepare, write, update, delete, format, device
/// operations) could change the player, and is refused before a byte goes out.
pub const READ_ONLY: [u32; 12] = [VERSION, SALT, AUTHENTICATE, DEVICE_DETAILS, STORAGE_DETAILS, DEVICE_SETTINGS, REQUEST_IO_LOCK, RELEASE_IO_LOCK, ALL_FILE_DETAILS, FILE_DETAILS, READ_FILE_CHUNK, HANGUP];

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Device { pub name: String, pub version: String, pub storages: u32 }
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Storage { pub files: u32, pub size: u64, pub free: u64, pub highest_fid: u32 }

fn bad(msg: impl Into<String>) -> io::Error { io::Error::new(io::ErrorKind::InvalidData, msg.into()) }
/// A fixed-size text field (device name, firmware version): up to the first NUL.
fn text(b: &[u8]) -> String { String::from_utf8_lossy(b.split(|&c| c == 0).next().unwrap_or(&[])).trim().to_string() }

pub struct Pearl<S> { s: S, sent: Vec<u32> }

impl<S: Read + Write> Pearl<S> {
    pub fn new(s: S) -> Self { Pearl { s, sent: vec![] } }
    pub fn get_ref(&self) -> &S { &self.s }
    /// The commands sent so far (the tests check what went out).
    pub fn sent(&self) -> &[u32] { &self.sent }

    fn send(&mut self, cmd: u32, payload: &[u8]) -> io::Result<()> {
        if !READ_ONLY.contains(&cmd) { return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("command {cmd} could change the Karma; bootleg only reads it"))); }
        let mut m = Vec::with_capacity(8 + payload.len() + 3);
        m.extend_from_slice(&MAGIC); m.extend_from_slice(&cmd.to_le_bytes()); m.extend_from_slice(payload);
        while m.len() % 4 != 0 { m.push(0); }
        self.sent.push(cmd); self.s.write_all(&m)?; self.s.flush()
    }
    fn bytes(&mut self, n: usize) -> io::Result<Vec<u8>> { let mut b = vec![0; n]; self.s.read_exact(&mut b)?; Ok(b) }
    fn u32(&mut self) -> io::Result<u32> { let mut b = [0; 4]; self.s.read_exact(&mut b)?; Ok(u32::from_le_bytes(b)) }
    fn u64(&mut self) -> io::Result<u64> { let mut b = [0; 8]; self.s.read_exact(&mut b)?; Ok(u64::from_le_bytes(b)) }
    /// Waits for the answer to `cmd`, skipping BUSY messages.
    fn answer(&mut self, cmd: u32) -> io::Result<()> {
        loop {
            let mut h = [0; 8]; self.s.read_exact(&mut h)?;
            if h[..4] != MAGIC { return Err(bad("that is not a Rio Karma (wrong message signature)")); }
            match u32::from_le_bytes([h[4], h[5], h[6], h[7]]) {
                BUSY => { self.u32()?; self.u32()?; }
                id if id == cmd => return Ok(()),
                NAK => return Err(bad(format!("the Karma did not accept request {cmd}"))),
                id => return Err(bad(format!("the Karma answered {id} to request {cmd}"))),
            }
        }
    }
    fn status(&mut self, what: &str) -> io::Result<()> { match self.u32()? { 0 => Ok(()), s => Err(io::Error::new(io::ErrorKind::Other, format!("the Karma refused {what} ({s})"))) } }

    pub fn version(&mut self, major: u32, minor: u32) -> io::Result<(u32, u32)> {
        let mut p = major.to_le_bytes().to_vec(); p.extend_from_slice(&minor.to_le_bytes());
        self.send(VERSION, &p)?; self.answer(VERSION)?; Ok((self.u32()?, self.u32()?))
    }
    /// Signs in; returns the status and the rights the Karma grants (the lock tells whether reading is allowed).
    pub fn authenticate(&mut self, password: &str) -> io::Result<(u32, u32)> {
        self.send(SALT, &[])?; self.answer(SALT)?; let salt = self.bytes(16)?;
        let mut h = Md5::new(); h.update(&salt); h.update(password.as_bytes());
        self.send(AUTHENTICATE, &h.finalize())?; self.answer(AUTHENTICATE)?;
        Ok((self.u32()?, self.u32()?))
    }
    pub fn device(&mut self) -> io::Result<Device> {
        self.send(DEVICE_DETAILS, &[])?; self.answer(DEVICE_DETAILS)?;
        let name = text(&self.bytes(32)?); let version = text(&self.bytes(32)?);
        Ok(Device { name, version, storages: self.u32()? })
    }
    pub fn storage(&mut self, id: u32) -> io::Result<Storage> {
        self.send(STORAGE_DETAILS, &id.to_le_bytes())?; self.answer(STORAGE_DETAILS)?; self.status("its storage details")?;
        Ok(Storage { files: self.u32()?, size: self.u64()?, free: self.u64()?, highest_fid: self.u32()? })
    }
    /// A properties answer: status, then text read four bytes at a time up to a word that ends in NUL.
    fn properties(&mut self, cmd: u32, arg: Option<u32>, what: &str) -> io::Result<Vec<u8>> {
        self.send(cmd, &arg.map(|a| a.to_le_bytes().to_vec()).unwrap_or_default())?; self.answer(cmd)?; self.status(what)?;
        let mut out = Vec::new();
        loop { let mut w = [0; 4]; self.s.read_exact(&mut w)?; out.extend_from_slice(&w); if w[3] == 0 { break; } if out.len() > 256 << 20 { return Err(bad("the Karma's answer never ended")); } }
        while out.last() == Some(&0) { out.pop(); }
        Ok(out)
    }
    /// The device settings (`key=value` lines; `device_generation` changes whenever the music changes).
    pub fn settings(&mut self) -> io::Result<Vec<u8>> { self.properties(DEVICE_SETTINGS, None, "its settings") }
    /// Every file's details (`key=value` lines, a blank line between files).
    pub fn all_details(&mut self) -> io::Result<Vec<u8>> { self.properties(ALL_FILE_DETAILS, None, "the file list") }
    pub fn details(&mut self, fid: u32) -> io::Result<Vec<u8>> { self.properties(FILE_DETAILS, Some(fid), "that file's details") }
    pub fn lock_for_reading(&mut self) -> io::Result<()> { self.send(REQUEST_IO_LOCK, &LOCK_READ.to_le_bytes())?; self.answer(REQUEST_IO_LOCK)?; self.status("reading") }
    pub fn unlock(&mut self) -> io::Result<()> { self.send(RELEASE_IO_LOCK, &[])?; self.answer(RELEASE_IO_LOCK)?; self.status("the release of its lock") }
    /// Reads `size` bytes of file `fid` at `offset` (size a multiple of 4, except the last piece of a file).
    pub fn read(&mut self, fid: u32, offset: u64, size: u64) -> io::Result<Vec<u8>> {
        let mut p = offset.to_le_bytes().to_vec(); p.extend_from_slice(&size.to_le_bytes()); p.extend_from_slice(&fid.to_le_bytes());
        self.send(READ_FILE_CHUNK, &p)?; self.answer(READ_FILE_CHUNK)?;
        let real = self.u64()?; self.status("the read")?;
        if real > size.max(4) + 4 { return Err(bad(format!("the Karma sent {real} bytes for {size}"))); }
        let mut data = self.bytes(((real + 3) / 4 * 4) as usize)?; data.truncate(real as usize);
        self.status("the read")?; Ok(data)
    }
    pub fn hangup(&mut self) -> io::Result<()> { self.send(HANGUP, &[])?; self.answer(HANGUP)?; self.status("hanging up") }
}

/// The Karma's escaping of binary values (a playlist): `\\`, `\n`, and `\xHH` for other control bytes.
pub fn unescape(v: &[u8]) -> Vec<u8> {
    let (mut out, mut i) = (Vec::with_capacity(v.len()), 0);
    let hex = |c: u8| (c as char).to_digit(16).unwrap_or(0) as u8;
    while i < v.len() {
        if v[i] == b'\\' && i + 1 < v.len() {
            match v[i + 1] { b'n' => { out.push(b'\n'); i += 2; } b'\\' => { out.push(b'\\'); i += 2; } b'x' if i + 3 < v.len() => { out.push(hex(v[i + 2]) * 16 + hex(v[i + 3])); i += 4; } _ => { out.push(v[i]); i += 1; } }
        } else { out.push(v[i]); i += 1; }
    }
    out
}
pub fn escape(v: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 2);
    for &c in v { match c { b'\\' => out.extend_from_slice(b"\\\\"), b'\n' => out.extend_from_slice(b"\\n"), c if c >= 32 => out.push(c), c => out.extend_from_slice(format!("\\x{c:02X}").as_bytes()) } }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn commands_that_could_change_the_karma_never_leave() {
        let mut p = Pearl::new(std::io::Cursor::new(Vec::<u8>::new()));
        for cmd in [UPDATE_DEVICE_SETTINGS, PREPARE, WRITE_FILE_CHUNK, UPDATE_FILE_DETAILS, DELETE_FILE, FORMAT_STORAGE, DEVICE_OPERATION] {
            let e = p.send(cmd, &[1, 2, 3, 4]).unwrap_err(); assert_eq!(e.kind(), std::io::ErrorKind::PermissionDenied, "{cmd}");
        }
        assert!(p.get_ref().get_ref().is_empty() && p.sent().is_empty(), "not a byte went out");
        let _ = p.lock_for_reading();      // no answer to read here: only what went out matters
        let out = p.get_ref().get_ref();
        assert_eq!((&out[4..8], &out[8..12]), (&REQUEST_IO_LOCK.to_le_bytes()[..], &LOCK_READ.to_le_bytes()[..]), "the only lock asked for is the read lock");
    }
    #[test]
    fn messages_are_signed_little_endian_and_padded() {
        let mut p = Pearl::new(std::io::Cursor::new(Vec::<u8>::new()));
        p.send(FILE_DETAILS, &[7, 0]).unwrap();
        assert_eq!(p.get_ref().get_ref(), &vec![0x52, 0x69, 0xC5, 0x8D, 14, 0, 0, 0, 7, 0, 0, 0]);
    }
    #[test]
    fn escaping_round_trips_every_byte() {
        let all: Vec<u8> = (0..=255u8).collect(); let e = escape(&all);
        assert!(!e.contains(&b'\n') && !e[..].windows(1).any(|w| w[0] < 32), "no raw control bytes or newlines");
        assert_eq!(unescape(&e), all);
        assert_eq!(unescape(br"a\\b\nc\x01\x1F"), vec![b'a', b'\\', b'b', b'\n', b'c', 1, 0x1F], "the escaped form, as the Karma stores it");
    }
}
