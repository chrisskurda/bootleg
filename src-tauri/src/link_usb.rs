// The link to a bootleg-pod player over a USB cable (link protocol §3a in bootleg-pod: Android Open Accessory). bootleg
// finds Android devices on USB, switches one into accessory mode naming bootleg-pod (Android then asks the person
// whether to open it), and runs the same link over the accessory's bulk endpoints: the same handshake, pairing confirmed
// on the player, and encryption as over the network (link.rs). Addresses look like `usb:<serial>`.
//   * no driver: libusb (compiled in, rusb "vendored") talks to the device from user space
//   * one handle per device, kept while it stays plugged in; sessions follow each other on it (a session ends with an
//     empty frame, bootleg_link::END_OF_SESSION), and a new session waits until the last one's reader has stopped
use bootleg_link::usb::{self as aoa, pieces, TRANSFER};
use rusb::{Context, DeviceHandle, UsbContext};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const PREFIX: &str = "usb:";
/// Phone and tablet makers' USB vendor ids (a device is also taken for Android by its interfaces: `looks_android`)
const ANDROID_VENDORS: &[u16] = &[0x18D1, 0x04E8, 0x0E8D, 0x05C6, 0x22B8, 0x2717, 0x2A70, 0x0FCE, 0x1004, 0x12D1, 0x0BB4, 0x17EF, 0x19D2, 0x2E04, 0x22D9, 0x0B05, 0x1782, 0x2207, 0x1F3A, 0x1949, 0x2D95, 0x29A9];
const CONTROL: Duration = Duration::from_secs(2);
/// a read waits this long at a time, so a session that ended stops reading soon
const POLL: Duration = Duration::from_millis(200);

/// An Android device on USB that bootleg-pod may be running on
#[derive(Debug, Clone, serde::Serialize)]
pub struct Found { pub serial: String, pub name: String, pub accessory: bool }

fn ctx() -> Result<Context, String> { Context::new().map_err(|e| format!("USB: {e}")) }
fn is_accessory(v: u16, p: u16) -> bool { v == aoa::AOA_VENDOR && aoa::AOA_PRODUCTS.contains(&p) }
/// MTP / PTP (class 6), adb (255/66/1) or RNDIS tethering (224/1/3): an Android device in any of its USB modes
fn looks_android(dev: &rusb::Device<Context>, vendor: u16) -> bool {
    if vendor == 0x05AC { return false }     // Apple
    if ANDROID_VENDORS.contains(&vendor) { return true }
    let Ok(cfg) = dev.active_config_descriptor() else { return false };
    cfg.interfaces().flat_map(|i| i.descriptors().collect::<Vec<_>>()).any(|d| matches!((d.class_code(), d.sub_class_code(), d.protocol_code()), (6, 1, 1) | (255, 66, 1) | (224, 1, 3)))
}
fn strings(dev: &rusb::Device<Context>, d: &rusb::DeviceDescriptor) -> Option<(String, String)> {
    let h = dev.open().ok()?;
    let serial = h.read_serial_number_string_ascii(d).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| format!("{}-{}", dev.bus_number(), dev.address()));
    let name = h.read_product_string_ascii(d).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "Android device".into());
    Some((serial, name))
}

/// Android devices on USB now (in accessory mode already, or switchable)
pub fn find() -> Vec<Found> {
    let Ok(c) = ctx() else { return vec![] };
    let Ok(list) = c.devices() else { return vec![] };
    list.iter().filter_map(|dev| {
        let d = dev.device_descriptor().ok()?;
        if d.class_code() == 9 { return None }     // hubs
        let accessory = is_accessory(d.vendor_id(), d.product_id());
        if !accessory && !looks_android(&dev, d.vendor_id()) { return None }
        let (serial, name) = strings(&dev, &d)?;
        Some(Found { serial, name: if accessory { "Android device (bootleg-pod)".into() } else { name }, accessory })
    }).collect()
}

/// Switch the device with this serial into accessory mode (Android open accessory: requests 51, 52, 53)
fn switch(serial: &str) -> Result<(), String> {
    let c = ctx()?;
    for dev in c.devices().map_err(|e| e.to_string())?.iter() {
        let Ok(d) = dev.device_descriptor() else { continue };
        if is_accessory(d.vendor_id(), d.product_id()) || !looks_android(&dev, d.vendor_id()) { continue }
        let Some((s, _)) = strings(&dev, &d) else { continue };
        if s != serial { continue }
        let h = dev.open().map_err(|e| format!("USB: {e}"))?;
        let mut v = [0u8; 2];
        h.read_control(0xC0, 51, 0, 0, &mut v, CONTROL).map_err(|e| format!("the device didn't answer as Android ({e})"))?;
        if u16::from_le_bytes(v) < 1 { return Err("this device can't connect to bootleg by cable (no accessory mode)".into()) }
        for (i, s) in [aoa::MANUFACTURER, aoa::MODEL, aoa::DESCRIPTION, aoa::VERSION, "", serial].iter().enumerate() {
            let mut b = s.as_bytes().to_vec(); b.push(0);
            h.write_control(0x40, 52, 0, i as u16, &b, CONTROL).map_err(|e| format!("USB: {e}"))?;
        }
        h.write_control(0x40, 53, 0, 0, &[], CONTROL).map_err(|e| format!("USB: {e}"))?;
        return Ok(())
    }
    Err("that device isn't plugged in".into())
}

/// One device in accessory mode, kept open while it stays plugged in
struct Dev { h: DeviceHandle<Context>, ep_in: u8, ep_out: u8, buf: Mutex<(Vec<u8>, usize)>, reading: AtomicBool, current: Mutex<Arc<AtomicBool>> }
fn open_accessory(serial: &str) -> Result<Arc<Dev>, String> {
    let c = ctx()?;
    let list = c.devices().map_err(|e| e.to_string())?;
    let accessories: Vec<_> = list.iter().filter(|d| d.device_descriptor().map(|x| is_accessory(x.vendor_id(), x.product_id())).unwrap_or(false)).collect();
    // the one with this serial; a single accessory whose serial can't be read is taken too
    let dev = accessories.iter().find(|d| d.device_descriptor().ok().and_then(|x| strings(d, &x)).map(|(s, _)| s == serial).unwrap_or(false)).or(if accessories.len() == 1 { accessories.first() } else { None })
        .ok_or("no bootleg-pod accessory on USB")?.clone();
    let h = dev.open().map_err(|e| format!("USB: {e}"))?;
    let cfg = dev.active_config_descriptor().map_err(|e| e.to_string())?;
    let alt = cfg.interfaces().next().and_then(|i| i.descriptors().next()).ok_or("the accessory has no interface")?;
    let bulk = |dir| alt.endpoint_descriptors().find(|e| e.transfer_type() == rusb::TransferType::Bulk && e.direction() == dir).map(|e| e.address());
    let (ep_in, ep_out) = (bulk(rusb::Direction::In).ok_or("no bulk in endpoint")?, bulk(rusb::Direction::Out).ok_or("no bulk out endpoint")?);
    let _ = h.set_auto_detach_kernel_driver(true);
    h.claim_interface(alt.interface_number()).map_err(|e| format!("USB: couldn't take the accessory ({e})"))?;
    Ok(Arc::new(Dev { h, ep_in, ep_out, buf: Mutex::default(), reading: AtomicBool::new(false), current: Mutex::new(Arc::new(AtomicBool::new(false))) }))
}
fn devices() -> &'static Mutex<HashMap<String, Arc<Dev>>> { static D: OnceLock<Mutex<HashMap<String, Arc<Dev>>>> = OnceLock::new(); D.get_or_init(Mutex::default) }

/// A new session on the cable to the device with this serial: switched into accessory mode first if it isn't, then
/// opened (or the open handle reused). Android asks the person to open bootleg-pod the first time.
pub fn session(serial: &str) -> Result<Box<dyn bootleg_link::Stream>, String> {
    // one session is set up at a time. The device map is only locked for a look or a change: a failing transfer below
    // takes it again (`gone`), which would never return if it were still held here.
    static SETUP: Mutex<()> = Mutex::new(());
    let _setup = SETUP.lock().unwrap_or_else(|e| e.into_inner());
    let open = devices().lock().unwrap().get(serial).cloned();
    let dev = match open {
        Some(d) => d,
        None => {
            if open_accessory(serial).is_err() {
                switch(serial)?;
                // the device comes back as an accessory; then bootleg-pod has to be opened for it
                let t = Instant::now();
                while t.elapsed() < Duration::from_secs(5) && find().iter().all(|f| !f.accessory) { std::thread::sleep(Duration::from_millis(200)) }
            }
            let d = open_accessory(serial).map_err(|e| format!("{e} (on the phone, allow bootleg-pod for this accessory)"))?;
            devices().lock().unwrap().insert(serial.into(), d.clone()); d
        }
    };
    // end the previous session on this cable and wait for its reader, so it can't take this session's bytes
    let closed = Arc::new(AtomicBool::new(false));
    std::mem::replace(&mut *dev.current.lock().unwrap(), closed.clone()).store(true, Ordering::Relaxed);
    let t = Instant::now();
    while dev.reading.load(Ordering::Relaxed) && t.elapsed() < POLL * 3 { std::thread::sleep(Duration::from_millis(10)) }
    // start over (link protocol §3a): drop whatever the player had waiting, end any session or handshake it is still in,
    // drop its answer to that, then the new handshake starts on a cable in step
    *dev.buf.lock().unwrap() = (vec![], 0);
    let drain = |for_: Duration| { let t = Instant::now(); let mut b = vec![0u8; TRANSFER]; while t.elapsed() < for_ { if !matches!(dev.h.read_bulk(dev.ep_in, &mut b, Duration::from_millis(50)), Ok(_)) { break } } };
    drain(Duration::from_millis(500));
    let cable = Cable { dev: dev.clone(), closed, timeout: Arc::new(Mutex::new(None)), serial: serial.into() };
    if let Err(e) = (Cable { closed: Arc::new(AtomicBool::new(false)), ..cable.share() }).write_all(&bootleg_link::END_OF_SESSION) { gone(serial); return Err(format!("USB: {e}")) }
    drain(Duration::from_millis(300));
    Ok(Box::new(cable))
}
/// The device was unplugged (or failed): forget its handle, so the next session finds it again
fn gone(serial: &str) { devices().lock().unwrap().remove(serial); }

/// One session's view of the cable (clones share it: the reader and the writer)
struct Cable { dev: Arc<Dev>, closed: Arc<AtomicBool>, timeout: Arc<Mutex<Option<Duration>>>, serial: String }
impl Read for Cable {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let mut g = self.dev.buf.lock().unwrap();
        if g.1 >= g.0.len() {
            let limit = *self.timeout.lock().unwrap();
            let start = Instant::now();
            let mut t = vec![0u8; TRANSFER];
            self.dev.reading.store(true, Ordering::Relaxed);
            let r = loop {
                if self.closed.load(Ordering::Relaxed) { break Err(io::Error::new(io::ErrorKind::ConnectionAborted, "session closed")) }
                match self.dev.h.read_bulk(self.dev.ep_in, &mut t, POLL) {
                    Ok(0) => continue,
                    Ok(n) => break Ok(n),
                    Err(rusb::Error::Timeout) => if limit.is_some_and(|l| start.elapsed() >= l) { break Err(io::Error::new(io::ErrorKind::TimedOut, "the player didn't answer")) },
                    Err(e) => { gone(&self.serial); break Err(io::Error::other(format!("USB: {e}"))) }
                }
            };
            self.dev.reading.store(false, Ordering::Relaxed);
            let n = r?;
            t.truncate(n); *g = (t, 0);
        }
        let n = out.len().min(g.0.len() - g.1);
        out[..n].copy_from_slice(&g.0[g.1..g.1 + n]); g.1 += n;
        Ok(n)
    }
}
impl Write for Cable {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> { self.write_all(b).map(|_| b.len()) }
    fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
        let mut at = 0;
        for p in pieces(b.len()) {
            let n = self.dev.h.write_bulk(self.dev.ep_out, &b[at..at + p], Duration::from_secs(10)).map_err(|e| { gone(&self.serial); io::Error::other(format!("USB: {e}")) })?;
            if n != p { return Err(io::Error::new(io::ErrorKind::WriteZero, "short write to the player")) }
            at += p;
        }
        Ok(())
    }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}
impl Cable { fn share(&self) -> Cable { Cable { dev: self.dev.clone(), closed: self.closed.clone(), timeout: self.timeout.clone(), serial: self.serial.clone() } } }
impl bootleg_link::Stream for Cable {
    fn try_clone(&self) -> io::Result<Box<dyn bootleg_link::Stream>> { Ok(Box::new(self.share())) }
    fn set_read_timeout(&self, t: Option<Duration>) -> io::Result<()> { *self.timeout.lock().unwrap() = t; Ok(()) }
    /// End this session: an empty frame tells the player, and this session's reader stops
    fn shutdown(&self) {
        if self.closed.swap(true, Ordering::Relaxed) { return }
        let _ = Cable { closed: Arc::new(AtomicBool::new(false)), ..self.share() }.write_all(&bootleg_link::END_OF_SESSION);
    }
}
