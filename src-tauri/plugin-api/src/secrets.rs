// Secrets (passwords, tokens, API keys, certificates: any credential) in the OS credential store: the macOS Keychain,
// the Windows Credential Manager, or the Secret Service on Linux (GNOME Keyring, KWallet). See docs/SECRETS.md.
//
// Keys (what callers name a secret):
//   source/<plugin>/<connection>   a library connection's secret config (written by the app's JS)
//   plugin/<id>/<name>             a plugin's own secrets: `plugin(id)` here, `api.secrets` in JS (the same secrets)
//   link/identity                  this computer's link key
//
// Where they rest:
//   * macOS: all of them in ONE Keychain item (service "org.skurda.bootleg", account `VAULT`), read once and kept in
//     memory. macOS asks per item whether an app may read it, and an unsigned or differently signed new build counts as
//     a new app, so one item means one question after an update instead of one per secret. Items written by earlier
//     versions (one per key) are moved into it and deleted. `access()` tells, without asking, whether reading would ask,
//     so the app can explain first (docs/SECRETS.md, "The macOS prompt").
//   * Windows and Linux: one item per key, as before (they never ask per app; Windows also limits an item's size).
// The core exposes this to JS as the `secret_*` commands; JS falls back to app storage when `status()` says there is
// no store. The self-test (and BOOTLEG_SECRETS=memory) uses a store in memory, so it never touches the real keychain.
use std::{collections::{BTreeMap, HashMap}, sync::{Arc, Mutex, OnceLock}};

use keyring_core::{CredentialStore, Entry, Error};
use serde::Serialize;

const SERVICE: &str = "org.skurda.bootleg";
/// The account of the one item that holds every secret on macOS. No slash, so it can't collide with a key.
pub const VAULT: &str = "bootleg-secrets";
const VAULT_FORMAT: u32 = 1;
/// What a read answers before the person has said go ahead (`unlock`), when macOS would ask.
pub const NOT_YET: &str = "the Keychain is waiting for you to allow bootleg (it explains first)";

enum Backend {
    #[allow(dead_code)]
    Os(Arc<CredentialStore>, &'static str),
    #[allow(dead_code)]
    Vault(Vault<OsItems>, &'static str),
    Memory(Mutex<HashMap<String, String>>),
    None(String),
}

static BACKEND: OnceLock<Backend> = OnceLock::new();

fn os_store() -> Result<(Arc<CredentialStore>, &'static str), Error> {
    #[cfg(target_os = "macos")]
    { Ok((apple_native_keyring_store::keychain::Store::new()?, "macOS Keychain")) }
    #[cfg(target_os = "windows")]
    { Ok((windows_native_keyring_store::Store::new()?, "Windows Credential Manager")) }
    #[cfg(target_os = "linux")]
    { Ok((zbus_secret_service_keyring_store::Store::new()?, "Secret Service")) }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    { Err(Error::NotSupportedByStore("no credential store on this platform".into())) }
}

fn backend() -> &'static Backend {
    BACKEND.get_or_init(|| {
        let memory = std::env::var("BOOTLEG_SECRETS").map(|v| v == "memory").unwrap_or(false) || std::env::var("BOOTLEG_SELFTEST").is_ok();
        if memory { return Backend::Memory(Mutex::new(HashMap::new())); }
        match os_store() {
            #[cfg(target_os = "macos")]
            Ok((s, name)) => Backend::Vault(Vault::new(OsItems { store: s, service: SERVICE }), name),
            #[cfg(not(target_os = "macos"))]
            Ok((s, name)) => Backend::Os(s, name),
            Err(e) => Backend::None(e.to_string()),
        }
    })
}

/// Keys are short, ASCII and path-like, so they read well and can't be confused with each other or with `VAULT`.
fn check_key(key: &str) -> Result<(), String> {
    let ok = !key.is_empty() && key.len() <= 200 && key != VAULT && key.bytes().all(|b| b.is_ascii_alphanumeric() || b"/:._-".contains(&b));
    if ok { Ok(()) } else { Err(format!("bad secret key {key:?}")) }
}

fn entry(store: &Arc<CredentialStore>, service: &str, key: &str) -> Result<Entry, String> { Entry::new_in_store(store, service, key).map_err(|e| e.to_string()) }

// ── The one-item store (macOS) ──────────────────────────────────────────────────────────────────────────────────────

/// Why a read did not give a value.
#[derive(Debug, PartialEq)]
pub(crate) enum Fail {
    /// Reading would have shown a prompt, and prompts were off (`quiet`).
    WouldAsk,
    Other(String),
}
impl From<String> for Fail { fn from(s: String) -> Self { Fail::Other(s) } }

/// What the one-item store needs from a credential store: items under one service, by account name.
pub(crate) trait Items: Send + Sync {
    /// `quiet`: never show a prompt; answer `Fail::WouldAsk` instead.
    fn read(&self, acct: &str, quiet: bool) -> Result<Option<String>, Fail>;
    fn write(&self, acct: &str, value: &str, quiet: bool) -> Result<(), Fail>;
    fn remove(&self, acct: &str) -> Result<(), String>;
    /// The accounts there are, without reading what they hold (listing never asks).
    fn list(&self) -> Result<Vec<String>, String>;
}

/// Every secret in one item, loaded once and then served from memory.
pub(crate) struct Vault<I: Items> {
    items: I, map: Mutex<Option<BTreeMap<String, String>>>, refused: Mutex<Option<String>>,
    /// Whether a read may make macOS ask. Only `unlock` (the person's Continue in the app's explanation) sets it:
    /// until then every read looks quietly and answers "not yet" if macOS would ask, so nothing that starts early (the
    /// link to handhelds, a native plugin) can put a prompt up before the explanation.
    may_ask: std::sync::atomic::AtomicBool,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct VaultFile { format: u32, items: BTreeMap<String, String> }

impl<I: Items> Vault<I> {
    pub(crate) fn new(items: I) -> Self { Vault { items, map: Mutex::new(None), refused: Mutex::new(None), may_ask: Default::default() } }

    /// Reads the item and moves older one-per-key items into it. With `quiet`, gives up with `WouldAsk` rather than
    /// show a prompt, and changes nothing.
    fn load(&self, quiet: bool) -> Result<BTreeMap<String, String>, Fail> {
        let mut map = match self.items.read(VAULT, quiet)? {
            Some(s) => {
                let f: VaultFile = serde_json::from_str(&s).map_err(|e| format!("the Keychain item {VAULT} can't be read ({e}); it was left as it is"))?;
                if f.format > VAULT_FORMAT { return Err(Fail::Other(format!("the Keychain item {VAULT} is from a newer bootleg (format {})", f.format))) }
                f.items
            }
            None => BTreeMap::new(),
        };
        // Older versions kept one item per key. Move each into the one item, then delete it. A legacy item macOS won't
        // let us read (the person said no) is left alone and tried again next time.
        let legacy: Vec<String> = self.items.list().unwrap_or_default().into_iter().filter(|a| check_key(a).is_ok()).collect();
        let mut moved = Vec::new();
        for a in &legacy {
            match self.items.read(a, quiet) {
                Ok(Some(v)) => { map.entry(a.clone()).or_insert(v); moved.push(a.clone()); }
                Ok(None) => {}
                Err(Fail::WouldAsk) => return Err(Fail::WouldAsk),
                Err(Fail::Other(_)) => {}
            }
        }
        if !moved.is_empty() {
            self.save(&map, quiet)?;
            for a in &moved { let _ = self.items.remove(a); }
        }
        Ok(map)
    }

    fn save(&self, map: &BTreeMap<String, String>, quiet: bool) -> Result<(), Fail> {
        let s = serde_json::to_string(&VaultFile { format: VAULT_FORMAT, items: map.clone() }).map_err(|e| e.to_string())?;
        self.items.write(VAULT, &s, quiet)
    }

    /// Runs `f` on the loaded secrets (loading them first, which may ask). Holding the lock across the keychain calls
    /// means there is only ever one question at a time, and everyone waiting gets its answer.
    /// After a refusal nothing asks again until `unlock` (the person's "Try again"), so one "no" is not followed by a
    /// prompt for every secret something still wants.
    fn with<R>(&self, f: impl FnOnce(&mut BTreeMap<String, String>) -> Result<R, String>) -> Result<R, String> {
        let mut g = self.map.lock().unwrap();
        if g.is_none() {
            if let Some(e) = self.refused.lock().unwrap().clone() { return Err(format!("the Keychain is locked for bootleg: {e}")) }
            let may_ask = self.may_ask.load(std::sync::atomic::Ordering::SeqCst);
            match self.load(!may_ask) {
                Ok(m) => *g = Some(m),
                Err(Fail::WouldAsk) => return Err(NOT_YET.to_string()),
                Err(Fail::Other(e)) => { *self.refused.lock().unwrap() = Some(e.clone()); return Err(e) }
            }
        }
        f(g.as_mut().unwrap())
    }

    /// "ready": reading needs no question (already loaded, nothing stored yet, or this build is trusted; loaded now).
    /// "ask": macOS will ask the person first. Never shows a prompt itself.
    pub(crate) fn access(&self) -> Result<&'static str, String> {
        let mut g = self.map.lock().unwrap();
        if g.is_some() { return Ok("ready") }
        match self.load(true) { Ok(m) => { *g = Some(m); Ok("ready") } Err(Fail::WouldAsk) => Ok("ask"), Err(Fail::Other(e)) => Err(e) }
    }
    /// How many one-per-key items from an older version are still waiting to be moved (listing never asks). macOS asks
    /// for each of them once, the time they are moved.
    pub(crate) fn moving(&self) -> usize { self.items.list().map(|l| l.iter().filter(|a| check_key(a).is_ok()).count()).unwrap_or(0) }
    pub(crate) fn unlock(&self) -> Result<(), String> {
        *self.refused.lock().unwrap() = None; self.may_ask.store(true, std::sync::atomic::Ordering::SeqCst);
        self.with(|_| Ok(()))
    }

    pub(crate) fn get(&self, key: &str) -> Result<Option<String>, String> { self.with(|m| Ok(m.get(key).cloned())) }
    pub(crate) fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.with(|m| {
            if m.get(key).map(String::as_str) == Some(value) { return Ok(()) }
            let mut next = m.clone(); next.insert(key.to_string(), value.to_string());
            self.save(&next, false).map_err(|e| format!("{e:?}"))?; *m = next; Ok(())
        })
    }
    pub(crate) fn delete(&self, key: &str) -> Result<(), String> {
        self.with(|m| {
            if !m.contains_key(key) { return Ok(()) }
            let mut next = m.clone(); next.remove(key);
            self.save(&next, false).map_err(|e| format!("{e:?}"))?; *m = next; Ok(())
        })
    }
}

/// The real store behind the one item.
pub(crate) struct OsItems { store: Arc<CredentialStore>, service: &'static str }

/// With prompts off, macOS answers a read it would have asked about with errSecInteractionNotAllowed (-25308) or, for an
/// item another build made, errSecAuthFailed (-25293; seen on macOS 27 for exactly this case).
#[cfg(target_os = "macos")]
fn would_ask(e: &Error) -> bool {
    let inner: Option<&(dyn std::error::Error + Send + Sync + 'static)> = match e { Error::PlatformFailure(b) | Error::NoStorageAccess(b) => Some(b.as_ref()), _ => None };
    inner.and_then(|b| b.downcast_ref::<security_framework::base::Error>()).map(|x| matches!(x.code(), -25308 | -25293)).unwrap_or(false)
}
#[cfg(not(target_os = "macos"))]
fn would_ask(_: &Error) -> bool { false }

/// Runs `f` with keychain prompts turned off for this process when `quiet`.
fn maybe_quiet<T>(quiet: bool, f: impl FnOnce() -> T) -> T {
    #[cfg(target_os = "macos")]
    if quiet {
        let _lock = security_framework::os::macos::keychain::SecKeychain::disable_user_interaction();
        return f();
    }
    let _ = quiet;
    f()
}

impl Items for OsItems {
    fn read(&self, acct: &str, quiet: bool) -> Result<Option<String>, Fail> {
        let e = entry(&self.store, self.service, acct)?;
        match maybe_quiet(quiet, || e.get_password()) {
            Ok(v) => Ok(Some(v)),
            Err(Error::NoEntry) => Ok(None),
            Err(x) if quiet && would_ask(&x) => Err(Fail::WouldAsk),
            Err(x) => Err(Fail::Other(x.to_string())),
        }
    }
    fn write(&self, acct: &str, value: &str, quiet: bool) -> Result<(), Fail> {
        let e = entry(&self.store, self.service, acct)?;
        match maybe_quiet(quiet, || e.set_password(value)) {
            Ok(()) => Ok(()),
            Err(x) if quiet && would_ask(&x) => Err(Fail::WouldAsk),
            Err(x) => Err(Fail::Other(x.to_string())),
        }
    }
    fn remove(&self, acct: &str) -> Result<(), String> {
        match entry(&self.store, self.service, acct)?.delete_credential() { Ok(()) | Err(Error::NoEntry) => Ok(()), Err(e) => Err(e.to_string()) }
    }
    fn list(&self) -> Result<Vec<String>, String> {
        let spec = HashMap::from([("service", self.service)]);
        let found = Entry::search_in_store(&self.store, &spec).map_err(|e| e.to_string())?;
        Ok(found.iter().filter_map(|e| e.get_specifiers()).filter(|(s, _)| s == self.service).map(|(_, a)| a).collect())
    }
}

// ── The public calls ────────────────────────────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct Status {
    pub store: String,
    pub kind: &'static str,
    pub error: Option<String>,
    /// "ready", or "ask" when reading the secrets will make macOS ask the person first (`access`).
    pub access: &'static str,
    /// Older one-per-key items still to be moved into the one item (macOS asks for each, once). 0 off macOS.
    pub moving: usize,
}

/// Where secrets go on this machine: `kind` is "os", "memory" or "none". Never shows a prompt.
pub fn status() -> Status {
    match backend() {
        Backend::Os(_, name) => Status { store: name.to_string(), kind: "os", error: None, access: "ready", moving: 0 },
        Backend::Vault(v, name) => match v.access() {
            Ok(a) => Status { store: name.to_string(), kind: "os", error: None, access: a, moving: if a == "ask" { v.moving() } else { 0 } },
            Err(e) => Status { store: name.to_string(), kind: "os", error: Some(e), access: "ready", moving: 0 },
        },
        Backend::Memory(_) => Status { store: "memory (self-test)".into(), kind: "memory", error: None, access: "ready", moving: 0 },
        Backend::None(e) => Status { store: String::new(), kind: "none", error: Some(e.clone()), access: "ready", moving: 0 },
    }
}

/// Reads the secrets now, asking the person if macOS wants to. Call it after explaining why (`status().access`).
pub fn unlock() -> Result<(), String> {
    match backend() { Backend::Vault(v, _) => v.unlock(), _ => Ok(()) }
}

pub fn get(key: &str) -> Result<Option<String>, String> {
    check_key(key)?;
    match backend() {
        Backend::Os(s, _) => match entry(s, SERVICE, key)?.get_password() { Ok(v) => Ok(Some(v)), Err(Error::NoEntry) => Ok(None), Err(e) => Err(e.to_string()) },
        Backend::Vault(v, _) => v.get(key),
        Backend::Memory(m) => Ok(m.lock().unwrap().get(key).cloned()),
        Backend::None(e) => Err(format!("no credential store: {e}")),
    }
}

pub fn set(key: &str, value: &str) -> Result<(), String> {
    check_key(key)?;
    match backend() {
        Backend::Os(s, _) => entry(s, SERVICE, key)?.set_password(value).map_err(|e| e.to_string()),
        Backend::Vault(v, _) => v.set(key, value),
        Backend::Memory(m) => { m.lock().unwrap().insert(key.to_string(), value.to_string()); Ok(()) }
        Backend::None(e) => Err(format!("no credential store: {e}")),
    }
}

pub fn delete(key: &str) -> Result<(), String> {
    check_key(key)?;
    match backend() {
        Backend::Os(s, _) => match entry(s, SERVICE, key)?.delete_credential() { Ok(()) | Err(Error::NoEntry) => Ok(()), Err(e) => Err(e.to_string()) },
        Backend::Vault(v, _) => v.delete(key),
        Backend::Memory(m) => { m.lock().unwrap().remove(key); Ok(()) }
        Backend::None(e) => Err(format!("no credential store: {e}")),
    }
}

/// A native plugin's own secrets, under the same `plugin/<id>/<name>` keys its JS half reaches with `api.secrets`.
/// Calls can block on the user (an unlock or access prompt): make them from a job or another worker thread.
pub fn plugin(id: &str) -> Scoped { Scoped(format!("plugin/{id}/")) }
pub struct Scoped(String);
impl Scoped {
    fn key(&self, name: &str) -> Result<String, String> {
        if name.is_empty() || name.len() > 80 || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) { return Err(format!("bad secret name {name:?}")); }
        Ok(format!("{}{name}", self.0))
    }
    pub fn get(&self, name: &str) -> Result<Option<String>, String> { get(&self.key(name)?) }
    pub fn set(&self, name: &str, value: &str) -> Result<(), String> { set(&self.key(name)?, value) }
    pub fn delete(&self, name: &str) -> Result<(), String> { delete(&self.key(name)?) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn keys() {
        assert!(check_key("source/subsonic/c1a2").is_ok());
        assert!(check_key("plugin/scrobble/listenbrainz.token").is_ok());
        for bad in ["", "a b", "x\n", "ünï", &"k".repeat(201), VAULT] { assert!(check_key(bad).is_err(), "{bad:?}"); }
    }

    /// A keychain in memory that behaves like macOS for a new, untrusted build: every item made by "another app" asks
    /// before it can be read (or overwritten), and counts the prompts it would have shown.
    #[derive(Default)]
    struct FakeKeychain { items: Mutex<BTreeMap<String, (String, bool)>>, prompts: AtomicUsize, deny: bool }
    impl FakeKeychain {
        fn old(&self, acct: &str, v: &str) { self.items.lock().unwrap().insert(acct.into(), (v.into(), true)); }
        fn ask(&self, foreign: bool, quiet: bool) -> Result<(), Fail> {
            if !foreign { return Ok(()) }
            if quiet { return Err(Fail::WouldAsk) }
            self.prompts.fetch_add(1, Ordering::SeqCst);
            if self.deny { Err(Fail::Other("denied".into())) } else { Ok(()) }
        }
        fn accounts(&self) -> Vec<String> { self.items.lock().unwrap().keys().cloned().collect() }
    }
    impl Items for &FakeKeychain {
        fn read(&self, acct: &str, quiet: bool) -> Result<Option<String>, Fail> {
            let it = self.items.lock().unwrap().get(acct).cloned();
            match it { None => Ok(None), Some((v, foreign)) => { self.ask(foreign, quiet)?; self.items.lock().unwrap().insert(acct.into(), (v.clone(), false)); Ok(Some(v)) } }
        }
        fn write(&self, acct: &str, value: &str, quiet: bool) -> Result<(), Fail> {
            let foreign = self.items.lock().unwrap().get(acct).map(|x| x.1).unwrap_or(false);
            self.ask(foreign, quiet)?; self.items.lock().unwrap().insert(acct.into(), (value.into(), false)); Ok(())
        }
        fn remove(&self, acct: &str) -> Result<(), String> { self.items.lock().unwrap().remove(acct); Ok(()) }
        fn list(&self) -> Result<Vec<String>, String> { Ok(self.accounts()) }
    }

    #[test]
    fn one_question_moves_every_old_item_into_one() {
        let kc = FakeKeychain::default();
        for (k, v) in [("plugin/scrobble/lastfmKey", "a"), ("plugin/acoustid/apiKey", "b"), ("source/subsonic/c1", "{\"token\":\"t\"}"), ("link/identity", "ff")] { kc.old(k, v); }
        let v = Vault::new(&kc);
        assert_eq!(v.access().unwrap(), "ask", "the old items need a question");
        assert_eq!(v.get("link/identity").unwrap_err(), NOT_YET, "something starting early gets \"not yet\"");
        assert!(v.set("link/identity", "new").is_err(), "and can't write over what it couldn't read");
        assert_eq!(kc.prompts.load(Ordering::SeqCst), 0, "nothing asked before the person said go ahead");
        v.unlock().unwrap();
        assert_eq!(v.get("plugin/acoustid/apiKey").unwrap().as_deref(), Some("b"));
        assert_eq!(v.get("link/identity").unwrap().as_deref(), Some("ff"));
        assert_eq!(kc.accounts(), vec![VAULT.to_string()], "the old items are gone, one is left");
        // A new build: everything is "another app's" again, and costs exactly one question.
        let before = kc.prompts.load(Ordering::SeqCst);
        for x in kc.items.lock().unwrap().values_mut() { x.1 = true; }
        let v2 = Vault::new(&kc);
        assert_eq!(v2.access().unwrap(), "ask");
        assert!(v2.get("link/identity").is_err()); v2.unlock().unwrap();
        assert_eq!(v2.get("source/subsonic/c1").unwrap().as_deref(), Some("{\"token\":\"t\"}"));
        for k in ["plugin/scrobble/lastfmKey", "plugin/acoustid/apiKey", "link/identity", "nope/x"] { let _ = v2.get(k).unwrap(); }
        v2.set("plugin/x/y", "z").unwrap();
        assert_eq!(kc.prompts.load(Ordering::SeqCst) - before, 1, "one question after an update, however many secrets");
    }

    #[test]
    fn a_trusted_build_reads_without_asking() {
        let kc = FakeKeychain::default();
        let v = Vault::new(&kc);
        assert_eq!(v.access().unwrap(), "ready", "nothing stored: nothing to ask");
        v.set("plugin/a/b", "1").unwrap(); v.set("plugin/a/c", "2").unwrap(); v.delete("plugin/a/b").unwrap();
        let v2 = Vault::new(&kc);
        assert_eq!(v2.access().unwrap(), "ready");
        assert_eq!(v2.get("plugin/a/c").unwrap().as_deref(), Some("2"));
        assert_eq!(v2.get("plugin/a/b").unwrap(), None);
        assert_eq!(kc.prompts.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_no_keeps_everything_and_changes_nothing() {
        let kc = FakeKeychain { deny: true, ..Default::default() };
        kc.old(VAULT, &serde_json::to_string(&VaultFile { format: 1, items: BTreeMap::from([("plugin/a/b".into(), "1".into())]) }).unwrap());
        let v = Vault::new(&kc);
        assert!(v.unlock().is_err());
        assert!(v.get("plugin/a/b").is_err());
        assert!(v.set("plugin/a/c", "2").is_err(), "nothing is written over secrets it could not read");
        assert!(kc.items.lock().unwrap()[VAULT].0.contains("plugin/a/b"));
        assert_eq!(kc.prompts.load(Ordering::SeqCst), 1, "after a no, nothing asks again by itself");
        assert!(v.unlock().is_err());
        assert_eq!(kc.prompts.load(Ordering::SeqCst), 2, "\"Try again\" asks again");
        assert_eq!(v.get("plugin/a/b").unwrap_err().contains("locked"), true);
        assert_eq!(kc.prompts.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn an_unreadable_item_is_never_overwritten() {
        let kc = FakeKeychain::default();
        kc.items.lock().unwrap().insert(VAULT.into(), ("not json".into(), false));
        let v = Vault::new(&kc);
        assert!(v.access().is_err());
        assert!(v.set("plugin/a/b", "1").is_err());
        assert_eq!(kc.items.lock().unwrap()[VAULT].0, "not json");
    }

    /// The real OS store (writes one item and deletes it again): `cargo test secrets -- --ignored`
    #[test]
    #[ignore]
    fn os_roundtrip() {
        let (store, name) = os_store().expect("credential store");
        let e = Entry::new_in_store(&store, SERVICE, "test/bootleg-check").unwrap();
        e.set_password("s3cret").unwrap();
        assert_eq!(e.get_password().unwrap(), "s3cret", "{name}");
        e.delete_credential().unwrap();
        assert!(matches!(e.get_password(), Err(Error::NoEntry)));
    }
    /// The one-item store on the real keychain, under a test service: made, listed, read quietly, deleted.
    #[test]
    #[ignore]
    fn os_vault_roundtrip() {
        let (store, _) = os_store().expect("credential store");
        let items = OsItems { store: store.clone(), service: "org.skurda.bootleg.test" };
        items.write("plugin/t/old", "legacy", false).unwrap();
        let v = Vault::new(items);
        assert_eq!(v.access().unwrap(), "ready", "items this binary made need no question");
        assert_eq!(v.get("plugin/t/old").unwrap().as_deref(), Some("legacy"));
        v.set("plugin/t/new", "x").unwrap();
        let again = OsItems { store, service: "org.skurda.bootleg.test" };
        assert_eq!(again.list().unwrap(), vec![VAULT.to_string()]);
        assert!(again.read(VAULT, true).unwrap().unwrap().contains("plugin/t/new"));
        again.remove(VAULT).unwrap();
        assert!(again.list().unwrap().is_empty());
    }
    /// Reading an item another app made, with prompts off, must answer "would ask" and show nothing:
    /// `BOOTLEG_PROBE=<account> cargo test secrets -- --ignored probe` (prints no secret).
    #[test]
    #[ignore]
    fn probe_existing_item_quietly() {
        let Ok(acct) = std::env::var("BOOTLEG_PROBE") else { return };
        let (store, _) = os_store().expect("credential store");
        let r = OsItems { store, service: SERVICE }.read(&acct, true);
        println!("quiet read of {acct}: {}", match &r { Ok(Some(_)) => "readable".into(), Ok(None) => "absent".into(), Err(e) => format!("{e:?}") });
    }
    #[test]
    fn memory_roundtrip() {
        std::env::set_var("BOOTLEG_SECRETS", "memory");
        assert_eq!(status().kind, "memory");
        assert_eq!(get("t/a").unwrap(), None);
        set("t/a", "s3cret").unwrap();
        assert_eq!(get("t/a").unwrap().as_deref(), Some("s3cret"));
        delete("t/a").unwrap(); delete("t/a").unwrap();
        assert_eq!(get("t/a").unwrap(), None);
        let p = plugin("scrobble");
        p.set("token", "x").unwrap();
        assert_eq!(get("plugin/scrobble/token").unwrap().as_deref(), Some("x"));
        assert!(p.get("../cd/x").is_err());
    }
}
