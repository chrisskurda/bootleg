//! Owner, carrier and guest (device format revision 1.1, §5c). A medium names what it belongs to in `[owner]`; a
//! bootleg-pod holding a medium it doesn't own is a guest there and writes nothing of its own to it. Changing the
//! owner (`set_owner`) is for callers that already have the person's yes (on the device, or in the desktop).
use crate::config::Owner;
use crate::players::{self, PlayerRecord};
use crate::sources::{safe, secrets_dir};
use crate::{io_err, now, Device, Error, Result};

/// What a player is to a paired medium it holds
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// the medium is its own: it records itself and its events there
    Owner,
    /// the medium belongs to something else: it plays from it and writes nothing of its own there
    Guest,
    /// no owner recorded and other players have used it: behave as revision 1.0 until the person decides
    Unowned,
}

impl Role {
    pub fn as_str(&self) -> &'static str { match self { Role::Owner => "owner", Role::Guest => "guest", Role::Unowned => "unowned" } }
    /// Whether this player may write its own things (its record, outbox, playlists) to the medium
    pub fn writes(&self) -> bool { !matches!(self, Role::Guest) }
}

/// A medium set up for a bootleg-pod (`kind`): the only kind a pod may take as its own without asking. Anything else
/// (`generic`, a speaker or car stereo profile) may be another player's storage that never reports itself.
pub fn for_pod(kind: &str) -> bool { kind == "pod" || kind == "bootleg-pod" }

/// The role of player `me` on a medium of `kind` with `owner` and these `players/` records (§5c table)
pub fn role_of(owner: Option<&Owner>, kind: &str, records: &[PlayerRecord], me: &str) -> Role {
    match owner {
        Some(o) if o.player.as_deref() == Some(me) => Role::Owner,
        Some(_) => Role::Guest,
        None if for_pod(kind) && records.iter().all(|r| r.id == me) => Role::Owner,
        None => Role::Unowned,
    }
}

pub fn role(dev: &Device, me: &str) -> Role { role_of(dev.config.owner.as_ref(), &dev.config.kind, &players::list(&dev.volume), me) }

/// A medium with no owner that no other player has used becomes this player's own (the one owner change made without
/// asking, §5c). Returns whether it wrote `[owner]`.
pub fn claim_if_sole(dev: &mut Device, me: &str, name: &str) -> Result<bool> {
    if dev.config.owner.is_some() || !for_pod(&dev.config.kind) || !players::list(&dev.volume).iter().all(|r| r.id == me) { return Ok(false) }
    dev.config.owner = Some(Owner { player: Some(me.into()), name: name.into(), since: Some(now()), ..Default::default() });
    dev.save_config()?;
    Ok(true)
}

/// Change the owner (a move, or carrying it for a player that doesn't run bootleg), after the person confirmed.
/// Removes the `players/` record of each id in `drop` and everything sealed to it under `secrets/`. `keep` is an id
/// that must not be dropped (the device doing this). Music, manifest, playlists, notes and outbox files are kept.
pub fn set_owner(dev: &mut Device, owner: Owner, drop: &[String], keep: Option<&str>) -> Result<()> {
    if owner.name.trim().is_empty() { return Err(Error::Refused("the owner needs a name".into())) }
    if let Some(k) = keep { if drop.iter().any(|d| d == k) { return Err(Error::Refused("a device can't drop itself".into())) } }
    // an empty id would name the whole secrets folder
    for id in drop.iter().filter(|d| !d.is_empty()) {
        let rec = players::file_of(&dev.volume, id);
        if rec.exists() { std::fs::remove_file(&rec).map_err(|e| io_err(&rec, e))?; }
        let sec = secrets_dir(&dev.volume).join(safe(id));
        if sec.exists() { std::fs::remove_dir_all(&sec).map_err(|e| io_err(&sec, e))?; }
    }
    dev.config.owner = Some(Owner { since: Some(now()), ..owner });
    dev.save_config()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Mode;

    fn rec(id: &str) -> PlayerRecord { PlayerRecord { id: id.into(), name: id.into(), ..Default::default() } }

    #[test]
    fn roles_follow_the_table() {
        let mine = Owner { player: Some("me".into()), name: "Me".into(), ..Default::default() };
        let hifi = Owner { player: None, name: "Hifi".into(), ..Default::default() };
        assert_eq!(role_of(Some(&mine), "pod", &[], "me"), Role::Owner);
        assert_eq!(role_of(Some(&mine), "pod", &[], "other"), Role::Guest);
        assert_eq!(role_of(Some(&hifi), "generic", &[rec("me")], "me"), Role::Guest);
        assert_eq!(role_of(None, "pod", &[], "me"), Role::Owner);
        assert_eq!(role_of(None, "bootleg-pod", &[rec("me")], "me"), Role::Owner);
        assert_eq!(role_of(None, "pod", &[rec("me"), rec("pi")], "me"), Role::Unowned);
        // a hifi's stick set up before revision 1.1 has no records (it never reports): not taken without asking
        assert_eq!(role_of(None, "storage-speaker", &[], "me"), Role::Unowned);
        assert_eq!(role_of(None, "generic", &[], "me"), Role::Unowned);
        assert!(!Role::Guest.writes() && Role::Unowned.writes());
    }

    #[test]
    fn claim_only_when_nobody_else_used_it() {
        let t = tempfile::tempdir().unwrap();
        let mut d = Device::init(t.path(), "Card", "pod", Mode::Add, "Music").unwrap();
        players::touch(t.path(), &rec("pi")).unwrap();
        assert!(!claim_if_sole(&mut d, "me", "Me").unwrap());
        assert!(d.config.owner.is_none());

        let t3 = tempfile::tempdir().unwrap();
        let mut d3 = Device::init(t3.path(), "Stick", "storage-speaker", Mode::Add, "Music").unwrap();
        assert!(!claim_if_sole(&mut d3, "me", "Me").unwrap(), "a speaker's storage is not claimed by a pod");

        let t2 = tempfile::tempdir().unwrap();
        let mut d2 = Device::init(t2.path(), "Card", "pod", Mode::Add, "Music").unwrap();
        players::touch(t2.path(), &rec("me")).unwrap();
        assert!(claim_if_sole(&mut d2, "me", "Me").unwrap());
        let again = Device::open(t2.path()).unwrap();
        assert_eq!(again.config.owner.as_ref().and_then(|o| o.player.as_deref()), Some("me"));
        assert!(!claim_if_sole(&mut Device::open(t2.path()).unwrap(), "me", "Me").unwrap());
    }

    #[test]
    fn a_move_drops_the_old_owner_and_what_was_sealed_to_it_and_keeps_the_rest() {
        let t = tempfile::tempdir().unwrap();
        let mut d = Device::init(t.path(), "Card", "pod", Mode::Add, "Music").unwrap();
        players::touch(t.path(), &rec("pi")).unwrap();
        players::touch(t.path(), &rec("hpp")).unwrap();
        let sealed = crate::sources::sealed_path(t.path(), "pi", "src1");
        std::fs::create_dir_all(sealed.parent().unwrap()).unwrap(); std::fs::write(&sealed, "x").unwrap();
        let ob = t.path().join(".bootleg/outbox/pi-1.jsonl");
        std::fs::create_dir_all(ob.parent().unwrap()).unwrap(); std::fs::write(&ob, "{}\n").unwrap();

        // the device doing the move can't drop itself, and an owner needs a name
        assert!(set_owner(&mut d, Owner { player: Some("hpp".into()), name: "HPP".into(), ..Default::default() }, &["hpp".into()], Some("hpp")).is_err());
        assert!(set_owner(&mut d, Owner { player: Some("hpp".into()), name: " ".into(), ..Default::default() }, &[], Some("hpp")).is_err());

        set_owner(&mut d, Owner { player: Some("hpp".into()), name: "HPP".into(), ..Default::default() }, &["pi".into()], Some("hpp")).unwrap();
        let ids: Vec<String> = players::list(t.path()).into_iter().map(|r| r.id).collect();
        assert_eq!(ids, vec!["hpp".to_string()]);
        assert!(!sealed.exists() && !sealed.parent().unwrap().exists());
        assert!(ob.exists(), "outbox files stay for the computer to merge");
        let o = Device::open(t.path()).unwrap().config.owner.unwrap();
        assert_eq!((o.player.as_deref(), o.name.as_str()), (Some("hpp"), "HPP"));
        assert!(o.since.is_some());
        assert_eq!(role(&Device::open(t.path()).unwrap(), "pi"), Role::Guest);
    }
}
