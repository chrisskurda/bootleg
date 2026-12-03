//! Secrets sealed to one player (device format §5b): only the player holding the private key can read them, so a lost
//! card or drive leaks nothing usable. SAFE-POD-009.
//!
//! A sealed value is the text `bootleg-sealed-1:` followed by base64 of `E || C`:
//! * `E`: a fresh X25519 public key, made for this value alone;
//! * `C`: ChaCha20-Poly1305 of the value under the key BLAKE2s-256("bootleg-sealed-1" || X25519(e, R) || E || R), with a
//!   zero nonce (the key is never used twice, since `e` is new each time) and the caller's `context` as associated data
//!   (for sources: `source:<id>`), so a sealed file moved to another source, or another player, does not open.
//!
//! `R` is the player's public key, published in its player record (§5, `public_key`).
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use blake2::{Blake2s256, Digest};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use curve25519_dalek::montgomery::MontgomeryPoint;
use std::path::Path;

pub const PREFIX: &str = "bootleg-sealed-1:";
const LABEL: &[u8] = b"bootleg-sealed-1";

/// A player's key pair. The secret half never leaves the player's own data folder.
#[derive(Clone)]
pub struct KeyPair { secret: [u8; 32], pub public: [u8; 32] }

impl std::fmt::Debug for KeyPair {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "KeyPair {{ public: {} }}", encode_key(&self.public)) }
}

fn random32() -> Result<[u8; 32], String> { let mut b = [0u8; 32]; getrandom::fill(&mut b).map_err(|e| format!("random: {e}"))?; Ok(b) }

impl KeyPair {
    pub fn generate() -> Result<KeyPair, String> { Ok(KeyPair::from_secret(random32()?)) }
    fn from_secret(secret: [u8; 32]) -> KeyPair { KeyPair { public: MontgomeryPoint::mul_base_clamped(secret).to_bytes(), secret } }
    /// The key pair kept in `file` (base64 of the secret half, readable by its owner only), made on first use.
    pub fn load_or_create(file: &Path) -> Result<KeyPair, String> {
        let read = match std::fs::read_to_string(file) {
            Ok(t) => Some(t),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            // a key that is there but can't be read now is not replaced: everything sealed to it would be lost
            Err(e) => return Err(format!("{}: {e}", file.display())),
        };
        if let Some(t) = read {
            let b = B64.decode(t.trim()).map_err(|e| format!("{}: {e}", file.display()))?;
            let s: [u8; 32] = b.try_into().map_err(|_| format!("{}: not a key", file.display()))?;
            return Ok(KeyPair::from_secret(s));
        }
        let kp = KeyPair::generate()?;
        if let Some(d) = file.parent() { std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?; }
        let tmp = file.with_extension("tmp");
        write_private(&tmp, B64.encode(kp.secret).as_bytes()).map_err(|e| format!("{}: {e}", tmp.display()))?;
        std::fs::rename(&tmp, file).map_err(|e| format!("{}: {e}", file.display()))?;
        Ok(kp)
    }
}

/// A new file only its owner can read, flushed (so a power loss doesn't leave an empty key behind)
fn write_private(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
    let mut f = o.open(file)?;
    // a leftover from an earlier try keeps its old mode; filesystems without modes (FAT) refuse, which is fine
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = f.set_permissions(std::fs::Permissions::from_mode(0o600)); }
    f.write_all(bytes)?;
    f.sync_all()
}

pub fn encode_key(k: &[u8; 32]) -> String { B64.encode(k) }
pub fn decode_key(s: &str) -> Option<[u8; 32]> { B64.decode(s.trim()).ok()?.try_into().ok() }

fn key(shared: &[u8; 32], e: &[u8; 32], r: &[u8; 32]) -> [u8; 32] {
    Blake2s256::new().chain_update(LABEL).chain_update(shared).chain_update(e).chain_update(r).finalize().into()
}

/// Seal `plain` to the player whose public key is `to`.
pub fn seal(to: &[u8; 32], context: &str, plain: &[u8]) -> Result<String, String> {
    let e = random32()?;
    let ep = MontgomeryPoint::mul_base_clamped(e).to_bytes();
    let shared = MontgomeryPoint(*to).mul_clamped(e).to_bytes();
    if shared == [0u8; 32] { return Err("not a usable public key".into()) }
    let c = ChaCha20Poly1305::new(&key(&shared, &ep, to).into())
        .encrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: plain, aad: context.as_bytes() })
        .map_err(|_| "seal failed".to_string())?;
    Ok(format!("{PREFIX}{}", B64.encode([&ep[..], &c[..]].concat())))
}

/// Open a value sealed to `me`. Fails (without saying more) when it was sealed to someone else, for another context, or
/// changed.
pub fn open(me: &KeyPair, context: &str, text: &str) -> Result<Vec<u8>, String> {
    let b = B64.decode(text.trim().strip_prefix(PREFIX).ok_or("not a sealed value")?).map_err(|_| "not a sealed value")?;
    if b.len() < 32 + 16 { return Err("not a sealed value".into()) }
    let ep: [u8; 32] = b[..32].try_into().unwrap();
    let shared = MontgomeryPoint(ep).mul_clamped(me.secret).to_bytes();
    ChaCha20Poly1305::new(&key(&shared, &ep, &me.public).into())
        .decrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: &b[32..], aad: context.as_bytes() })
        .map_err(|_| "can't be opened here".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_player_it_was_sealed_to_opens_it_for_that_context() {
        let (a, b) = (KeyPair::generate().unwrap(), KeyPair::generate().unwrap());
        let s = seal(&a.public, "source:c1", br#"{"token":"abc"}"#).unwrap();
        assert!(s.starts_with(PREFIX) && !s.contains("abc"), "the value is not in the text");
        assert_eq!(open(&a, "source:c1", &s).unwrap(), br#"{"token":"abc"}"#);
        assert!(open(&b, "source:c1", &s).is_err(), "another player can't");
        assert!(open(&a, "source:c2", &s).is_err(), "moved to another source, it doesn't open");
        let mut t = s.clone(); let n = t.len() - 3; t.replace_range(n..n + 1, if &s[n..n + 1] == "A" { "B" } else { "A" });
        assert!(open(&a, "source:c1", &t).is_err(), "changed, it doesn't open");
        assert_ne!(seal(&a.public, "source:c1", b"x").unwrap(), seal(&a.public, "source:c1", b"x").unwrap(), "fresh each time");
        assert!(seal(&[0u8; 32], "x", b"x").is_err(), "a degenerate key is refused");
    }
    #[test]
    fn the_key_file_is_made_once_and_kept_private() {
        let d = tempfile::tempdir().unwrap(); let f = d.path().join("seal-key");
        let a = KeyPair::load_or_create(&f).unwrap(); let b = KeyPair::load_or_create(&f).unwrap();
        assert_eq!(a.public, b.public);
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600); }
        assert_eq!(decode_key(&encode_key(&a.public)), Some(a.public));
    }
}
