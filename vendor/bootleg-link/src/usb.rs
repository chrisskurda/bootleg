//! The link over a USB cable: Android Open Accessory (link protocol §3a). The computer switches an Android device into
//! accessory mode (control requests 51, 52, 53) naming this accessory; Android asks the person to open bootleg-pod for
//! it, and the app gets a file for the cable. The link then runs over it exactly as over TCP: the same handshake,
//! pairing and encryption. The computer's side (libusb) lives in the desktop app; this module has what both agree on and
//! the player's end, which is plain file I/O, so the crate stays pure Rust.
//!
//! Two rules make a cable behave like a stream:
//! * every write ends with a short packet (`pieces`): a USB transfer only ends on a packet shorter than the maximum, so
//!   a write that is a whole number of packets would wait at the other end for more;
//! * a session ends with `END_OF_SESSION` (an empty frame), not by closing: the cable stays open for the next session.
use std::io::{self, Read, Write};
use std::sync::{Arc, Mutex};

/// What the computer tells the device it is, and what bootleg-pod's accessory filter matches (manufacturer, model)
pub const MANUFACTURER: &str = "bootleg";
pub const MODEL: &str = "bootleg-pod";
pub const DESCRIPTION: &str = "bootleg: sync and remote over a USB cable";
pub const VERSION: &str = "1";
/// Google's ids for a device in accessory mode (0x2D00 accessory; 0x2D01 with adb; up to 0x2D05 with audio)
pub const AOA_VENDOR: u16 = 0x18D1;
pub const AOA_PRODUCTS: std::ops::RangeInclusive<u16> = 0x2D00..=0x2D05;
/// The largest piece read or written at once: Android's accessory driver moves 16 KiB per request
pub const TRANSFER: usize = 16384;
/// Every USB speed's packet size divides this (full 64, high 512, super 1024)
const PACKET: usize = 64;

/// How to write `n` bytes so each write ends with a short packet: pieces under TRANSFER bytes, none a multiple of PACKET
pub fn pieces(n: usize) -> Vec<usize> {
    let mut out = vec![];
    let mut left = n;
    while left > 0 {
        let mut take = left.min(TRANSFER - 1);
        if take % PACKET == 0 { take -= 1 }
        // 1 byte (all that is left, or split off) is always short
        if take == 0 { take = 1 }
        out.push(take);
        left -= take;
    }
    out
}

/// The player's end of the cable on Android: the accessory's file (from `UsbManager.openAccessory`). Reads take whole
/// transfers into a buffer shared by every clone (a short read would lose the rest of a transfer); writes go out in
/// `pieces`. A read error (the cable pulled, the accessory closed) marks it gone for good.
pub struct Accessory { file: Arc<std::fs::File>, buf: Arc<Mutex<(Vec<u8>, usize)>>, gone: Arc<std::sync::atomic::AtomicBool> }
impl Accessory {
    /// Takes ownership of `fd`
    #[cfg(unix)]
    pub fn from_fd(fd: std::os::fd::RawFd) -> Accessory {
        use std::os::fd::FromRawFd;
        Accessory { file: Arc::new(unsafe { std::fs::File::from_raw_fd(fd) }), buf: Arc::default(), gone: Arc::default() }
    }
    /// For tests: any file
    pub fn from_file(f: std::fs::File) -> Accessory { Accessory { file: Arc::new(f), buf: Arc::default(), gone: Arc::default() } }
    pub fn gone(&self) -> bool { self.gone.load(std::sync::atomic::Ordering::Relaxed) }
}
impl Read for Accessory {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let mut g = self.buf.lock().unwrap();
        if g.1 >= g.0.len() {
            let mut t = vec![0u8; TRANSFER];
            let n = match (&*self.file).read(&mut t) { Ok(n) => n, Err(e) => { self.gone.store(true, std::sync::atomic::Ordering::Relaxed); return Err(e) } };
            if n == 0 { return Ok(0) }
            t.truncate(n); *g = (t, 0);
        }
        let n = out.len().min(g.0.len() - g.1);
        out[..n].copy_from_slice(&g.0[g.1..g.1 + n]); g.1 += n;
        Ok(n)
    }
}
impl Write for Accessory {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> { self.write_all(b).map(|_| b.len()) }
    fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
        let mut at = 0;
        for p in pieces(b.len()) {
            // one write per piece: a piece written in parts would end in a full packet
            let n = (&*self.file).write(&b[at..at + p]).inspect_err(|_| self.gone.store(true, std::sync::atomic::Ordering::Relaxed))?;
            if n != p { return Err(io::Error::new(io::ErrorKind::WriteZero, "short write to the accessory")) }
            at += p;
        }
        Ok(())
    }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}
impl crate::Stream for Accessory {
    fn try_clone(&self) -> io::Result<Box<dyn crate::Stream>> { Ok(Box::new(Accessory { file: self.file.clone(), buf: self.buf.clone(), gone: self.gone.clone() })) }
    /// An accessory file can't time out a read; the handshake waits until the computer writes or the cable goes
    fn set_read_timeout(&self, _t: Option<std::time::Duration>) -> io::Result<()> { Ok(()) }
    /// Ends this side's session the way the cable can: an empty frame (the reader stays blocked until the other side answers or the cable goes)
    fn shutdown(&self) { let _ = Accessory { file: self.file.clone(), buf: self.buf.clone(), gone: self.gone.clone() }.write_all(&crate::END_OF_SESSION); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_write_ends_with_a_short_packet() {
        for n in [1usize, 2, 63, 64, 65, 511, 512, 1024, 16383, 16384, 16385, 40000, 65536, 65538] {
            let p = pieces(n);
            assert_eq!(p.iter().sum::<usize>(), n, "{n}: all of it");
            assert!(p.iter().all(|&x| x > 0 && x < TRANSFER && x % PACKET != 0), "{n}: {p:?}");
        }
        assert!(pieces(0).is_empty());
    }
}
