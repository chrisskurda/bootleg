//! Server connections sent to a medium (device format §5a): `.bootleg/sources.toml` with what a player needs to reach
//! each one except its secrets, and per player `.bootleg/secrets/<player>/<source>.sealed` holding the secret fields
//! sealed to that player's key (§5b, `sealed.rs`). The desktop writes them when it syncs, only for players that reported
//! a network and a key; a player reads them and opens only what was sealed to it.
//!
//! ```toml
//! # .bootleg/sources.toml
//! format = 1
//! [[source]]
//! id = "c1k3x9"            # the desktop's connection id
//! plugin = "subsonic"      # subsonic, jellyfin, plex, stemserver, …
//! title = "Home server"
//! secrets = ["token"]      # config fields sent sealed, never here
//! [source.config]
//! url = "https://music.example"
//! username = "me"
//! salt = "4f1c"
//! ```
use crate::players::PlayerRecord;
use crate::sealed::{self, KeyPair};
use crate::{io_err, write_atomic, Device, Error, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FORMAT: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Source {
    pub id: String,
    pub plugin: String,
    #[serde(default)]
    pub title: String,
    /// names of the config fields that travel sealed; they are never in `config`
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub secrets: Vec<String>,
    #[serde(default)]
    pub config: toml::Table,
    #[serde(flatten)]
    pub extra: toml::Table,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct File {
    #[serde(default)]
    format: u32,
    #[serde(default, rename = "source", skip_serializing_if = "Vec::is_empty")]
    sources: Vec<Source>,
}

pub(crate) fn safe(id: &str) -> String { id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect() }
fn file(volume: &Path) -> PathBuf { Device::meta_dir_of(volume).join("sources.toml") }
pub(crate) fn secrets_dir(volume: &Path) -> PathBuf { Device::meta_dir_of(volume).join("secrets") }
pub fn sealed_path(volume: &Path, player: &str, source: &str) -> PathBuf { secrets_dir(volume).join(safe(player)).join(format!("{}.sealed", safe(source))) }
/// The associated data a source's secrets are sealed with (§5b)
pub fn context(source: &str) -> String { format!("source:{source}") }

/// The sources on a medium (none when there is no file, or it is from a newer format)
pub fn list(volume: &Path) -> Vec<Source> {
    let Ok(t) = std::fs::read_to_string(file(volume)) else { return vec![] };
    match toml::from_str::<File>(&t) { Ok(f) if f.format <= FORMAT => f.sources, _ => vec![] }
}

/// A player that can be sent sources: it reported a network and a usable key.
pub fn can_receive(p: &PlayerRecord) -> bool { p.network && p.public_key.as_deref().and_then(sealed::decode_key).is_some() }

/// What `write` did, for the desktop to show
#[derive(Debug, Default, PartialEq)]
pub struct Written { pub sources: usize, pub players: Vec<String>, pub sealed: usize, pub removed: usize }

/// Desktop: put `sources` on the medium, each one's secret fields (`secret(source) → {field: value}`) sealed to every
/// player that can receive them. Secret fields are taken out of `config` if the caller left them in. An empty list
/// takes everything off again. Only `.bootleg/sources.toml` and `.bootleg/secrets/` are written; sealed files of sources
/// no longer sent are removed.
pub fn write(dev: &Device, sources: &[Source], secret: &dyn Fn(&Source) -> Option<serde_json::Map<String, serde_json::Value>>) -> Result<Written> {
    let vol = &dev.volume;
    // with an owner recorded (revision 1.1, §5c) only the owner is sealed to: never a guest or a visitor, and nobody
    // when the owner doesn't run bootleg. Without one (a 1.0 medium) every player that can receive them is.
    let players: Vec<PlayerRecord> = crate::players::list(vol).into_iter().filter(can_receive)
        .filter(|p| match &dev.config.owner { None => true, Some(o) => o.player.as_deref() == Some(p.id.as_str()) }).collect();
    let mut out = Written { sources: sources.len(), players: players.iter().map(|p| p.id.clone()).collect(), ..Default::default() };
    let clean: Vec<Source> = sources.iter().map(|s| { let mut s = s.clone(); for k in &s.secrets.clone() { s.config.remove(k); } s }).collect();
    let f = file(vol);
    if clean.is_empty() {
        if f.exists() { std::fs::remove_file(&f).map_err(|e| io_err(&f, e))?; }
    } else {
        let text = toml::to_string(&File { format: FORMAT, sources: clean.clone() }).map_err(|e| Error::Parse(f.clone(), e.to_string()))?;
        write_atomic(&f, text.as_bytes())?;
    }
    for p in &players {
        let key = sealed::decode_key(p.public_key.as_deref().unwrap_or_default()).expect("can_receive checked it");
        let mut keep = vec![];
        for s in clean.iter().filter(|s| !s.secrets.is_empty()) {
            let Some(values) = secret(s) else { continue };
            let values: serde_json::Map<_, _> = values.into_iter().filter(|(k, _)| s.secrets.contains(k)).collect();
            let text = sealed::seal(&key, &context(&s.id), serde_json::to_string(&values).unwrap_or_default().as_bytes()).map_err(|e| Error::Parse(vol.clone(), e))?;
            let path = sealed_path(vol, &p.id, &s.id);
            std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| io_err(&path, e))?;
            write_atomic(&path, text.as_bytes())?;
            keep.push(path); out.sealed += 1;
        }
        out.removed += remove_others(&secrets_dir(vol).join(safe(&p.id)), &keep)?;
    }
    if dev.config.owner.is_some() {
        // with an owner, nothing stays sealed to anyone else (a guest or a visitor sealed to before the owner was set)
        if let Ok(rd) = std::fs::read_dir(secrets_dir(vol)) {
            for d in rd.flatten() { if !players.iter().any(|p| safe(&p.id) == d.file_name().to_string_lossy()) { out.removed += remove_others(&d.path(), &[])?; } }
        }
    }
    if clean.is_empty() {
        // nothing sent: no player keeps sealed secrets either (also those of players that no longer report a key)
        if let Ok(rd) = std::fs::read_dir(secrets_dir(vol)) { for d in rd.flatten() { out.removed += remove_others(&d.path(), &[])?; } }
    }
    Ok(out)
}

/// Remove the `.sealed` files in `dir` that are not in `keep`; the folder too when it ends up empty
fn remove_others(dir: &Path, keep: &[PathBuf]) -> Result<usize> {
    let mut n = 0;
    let Ok(rd) = std::fs::read_dir(dir) else { return Ok(0) };
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().map(|x| x == "sealed").unwrap_or(false) && !keep.contains(&p) { std::fs::remove_file(&p).map_err(|e| io_err(&p, e))?; n += 1; }
    }
    let _ = std::fs::remove_dir(dir);
    Ok(n)
}

/// What a player has of one source
#[derive(Debug, Clone, PartialEq)]
pub enum Secrets {
    /// the source needs none
    None,
    /// opened: the secret fields, ready to use
    Open(serde_json::Map<String, serde_json::Value>),
    /// none were sealed to this player (it was not able to receive them at the last sync)
    NotSent,
    /// a sealed file is there but doesn't open with this player's key (made for an older key, or changed)
    Unreadable,
}

/// Player: the secrets of `source` sealed to this player (`id`, key pair `me`)
pub fn secrets_for(volume: &Path, id: &str, me: &KeyPair, source: &Source) -> Secrets {
    if source.secrets.is_empty() { return Secrets::None }
    let Ok(text) = std::fs::read_to_string(sealed_path(volume, id, &source.id)) else { return Secrets::NotSent };
    match sealed::open(me, &context(&source.id), &text).ok().and_then(|b| serde_json::from_slice(&b).ok()) { Some(m) => Secrets::Open(m), None => Secrets::Unreadable }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::players::PlayerRecord;

    fn medium() -> (tempfile::TempDir, Device) {
        let d = tempfile::tempdir().unwrap();
        let dev = Device::init(d.path(), "Test", "generic", crate::config::Mode::Add, "Music/bootleg").unwrap();
        (d, dev)
    }
    fn player(vol: &Path, id: &str, kp: Option<&KeyPair>, network: bool) {
        crate::players::touch(vol, &PlayerRecord { id: id.into(), name: id.into(), network, public_key: kp.map(|k| sealed::encode_key(&k.public)), ..Default::default() }).unwrap();
    }
    fn subsonic() -> Source {
        let mut config = toml::Table::new();
        config.insert("url".into(), "https://music.example".into()); config.insert("username".into(), "me".into());
        config.insert("token".into(), "SECRET-TOKEN".into());           // left in by the caller: must not reach the file
        Source { id: "c1".into(), plugin: "subsonic".into(), title: "Home".into(), secrets: vec!["token".into()], config, extra: Default::default() }
    }
    fn token(_: &Source) -> Option<serde_json::Map<String, serde_json::Value>> { let mut m = serde_json::Map::new(); m.insert("token".into(), "SECRET-TOKEN".into()); Some(m) }

    #[test]
    fn secrets_go_only_to_players_that_can_use_them_and_never_in_plain_text() {
        let (_d, dev) = medium(); let vol = dev.volume.clone();
        let (pod, other) = (KeyPair::generate().unwrap(), KeyPair::generate().unwrap());
        player(&vol, "pod-a", Some(&pod), true);
        player(&vol, "pod-b", Some(&other), false);                      // no network: gets the list, no secrets
        player(&vol, "rockbox", None, true);                              // no key: nothing sealed to it
        let w = write(&dev, &[subsonic()], &token).unwrap();
        assert_eq!((w.sources, w.players.clone(), w.sealed), (1, vec!["pod-a".to_string()], 1));
        // nothing secret anywhere in plain text on the medium
        for e in walk(&vol) { let t = std::fs::read(&e).unwrap(); assert!(!String::from_utf8_lossy(&t).contains("SECRET-TOKEN"), "{} has the token", e.display()); }
        let s = &list(&vol)[0];
        assert_eq!((s.plugin.as_str(), s.config.get("token")), ("subsonic", None));
        assert_eq!(secrets_for(&vol, "pod-a", &pod, s), Secrets::Open(token(s).unwrap()));
        assert_eq!(secrets_for(&vol, "pod-b", &other, s), Secrets::NotSent);
        // pod-a's file copied into pod-b's place doesn't open with pod-b's key
        std::fs::create_dir_all(sealed_path(&vol, "pod-b", "c1").parent().unwrap()).unwrap();
        std::fs::copy(sealed_path(&vol, "pod-a", "c1"), sealed_path(&vol, "pod-b", "c1")).unwrap();
        assert_eq!(secrets_for(&vol, "pod-b", &other, s), Secrets::Unreadable);
    }
    #[test]
    fn with_an_owner_only_the_owner_is_sealed_to() {
        let (_d, mut dev) = medium(); let vol = dev.volume.clone();
        let (pi, hpp) = (KeyPair::generate().unwrap(), KeyPair::generate().unwrap());
        player(&vol, "pi", Some(&pi), true);
        player(&vol, "hpp", Some(&hpp), true);
        write(&dev, &[subsonic()], &token).unwrap();                       // 1.0 medium: both
        assert!(sealed_path(&vol, "pi", "c1").exists() && sealed_path(&vol, "hpp", "c1").exists());
        // owned by the pi: the hpp is a guest there and loses what was sealed to it
        dev.config.owner = Some(crate::config::Owner { player: Some("pi".into()), name: "Pi".into(), ..Default::default() });
        let w = write(&dev, &[subsonic()], &token).unwrap();
        assert_eq!((w.players.clone(), w.sealed, w.removed), (vec!["pi".to_string()], 1, 1));
        assert!(sealed_path(&vol, "pi", "c1").exists() && !sealed_path(&vol, "hpp", "c1").exists());
        // owned by a hifi (no bootleg player): nobody
        dev.config.owner = Some(crate::config::Owner { player: None, name: "Hifi".into(), ..Default::default() });
        let w = write(&dev, &[subsonic()], &token).unwrap();
        assert_eq!((w.players.len(), w.sealed), (0, 0));
        assert!(!sealed_path(&vol, "pi", "c1").exists());
        assert_eq!(list(&vol).len(), 1, "the connection list itself is kept");
    }
    #[test]
    fn taking_a_source_off_removes_its_sealed_secrets() {
        let (_d, dev) = medium(); let vol = dev.volume.clone();
        let pod = KeyPair::generate().unwrap(); player(&vol, "pod-a", Some(&pod), true);
        write(&dev, &[subsonic()], &token).unwrap();
        assert!(sealed_path(&vol, "pod-a", "c1").exists());
        let w = write(&dev, &[], &token).unwrap();
        assert_eq!(w.removed, 1);
        assert!(list(&vol).is_empty() && !sealed_path(&vol, "pod-a", "c1").exists() && !Device::meta_dir_of(&vol).join("sources.toml").exists());
        // the rest of .bootleg/ is untouched
        assert!(Device::meta_dir_of(&vol).join("device.toml").exists());
    }
    fn walk(d: &Path) -> Vec<PathBuf> {
        let mut v = vec![];
        for e in std::fs::read_dir(d).unwrap().flatten() { let p = e.path(); if p.is_dir() { v.extend(walk(&p)) } else { v.push(p) } }
        v
    }
}
