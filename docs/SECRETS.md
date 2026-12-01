# Secrets

A secret is anything that lets someone act as you or read what is yours: a password, a server token, an API key, an OAuth refresh token, a session cookie, a client certificate or private key, a pairing key. bootleg keeps every one of them in the operating system's credential store, never with its settings, its library cache or its exports:

| Platform | Store | Where to see the items |
|---|---|---|
| macOS | Keychain (login keychain) | Keychain Access, search for `org.skurda.bootleg` |
| Windows | Credential Manager | Control Panel → Credential Manager → Windows Credentials |
| Linux | Secret Service (GNOME Keyring, KWallet, KeePassXC) | Seahorse ("Passwords and Keys") or your keyring's app |

If there is no store (the browser build, or Linux with no keyring running) secrets go in app storage on that computer, as before. *Settings → Plugins → Secrets* says which one is in use: a green **secure** badge for a system store, an amber **not encrypted** one for app storage.

## What is stored

Every secret has a key that says what it is:

- `source/<plugin>/<connection>`: the secret config of a library connection, as one JSON object. For Subsonic that is the salted token (`{"token": "…"}`); the password itself is never stored anywhere.
- `plugin/<id>/<name>`: a plugin's or extension's own secrets (a scrobbler's token, for example), written through `api.secrets` in JS or `secrets::plugin(id)` in its native code.

- `link/identity`: this computer's key for the bootleg link to handhelds.

On **macOS** all of them rest in **one** Keychain item: service `org.skurda.bootleg`, account `bootleg-secrets`, holding a small JSON object (`{"format": 1, "items": {key: value}}`). On **Windows and Linux** each key is its own item under that service, with the key as the account name.

Today the only secrets the core itself keeps are the Subsonic token and the link key. Things that only live while the app runs (the LAN media server's share links) are not stored at all.

Disconnecting a server, or deleting its library, deletes its item. Connections saved by earlier versions are moved into the store the next time bootleg starts.

## For plugin authors

**Source plugins** list their secret config fields in `secrets` (Subsonic: `secrets: ['token']`). `connect()` still returns them in `config`; the app takes them out before saving, keeps them in the store, and puts them back into the config it passes to `session(config)`. Nothing else changes.

**Every plugin and extension** (spec 1 too) gets `api.secrets`. Anything secret goes here, never in `api.settings`:
```js
await api.secrets.set('token', value)   // '' or null deletes
await api.secrets.get('token')          // → string | null
await api.secrets.delete('token')
api.secrets.secure                      // true when a system store is in use
api.secrets.where                       // "in the macOS Keychain", for your settings text
```
Values are strings: store binary data (a certificate, a key) as base64, and several fields as JSON. Names are `[A-Za-z0-9._-]`, up to 80 characters, and a plugin only ever sees its own. This keeps plugins from reading each other's secrets by mistake. It is not a sandbox: all plugins run in the app's window, which is why enabling one asks for confirmation.

**Native code** (Rust, plugin spec §5.3) uses the same items through `bootleg_plugin_api::secrets::plugin("<id>")`, with `get`, `set` and `delete`. A call can wait on a keychain prompt, so make it from a job or a worker thread. A **helper process** (spec 2.1) never reads the keychain itself; the plugin passes it what it needs.

## Implementation

- Rust: the store is `src-tauri/plugin-api/src/secrets.rs` (so native plugins share it), and `src-tauri/src/secrets.rs` exposes it to JS as `secret_status`, `secret_get`, `secret_set`, `secret_delete`. It uses `keyring-core` with `apple-native-keyring-store`, `windows-native-keyring-store` and `zbus-secret-service-keyring-store` (all MIT/Apache-2.0; the Linux one is pure Rust and needs no system library).
- JS: `src/lib/secrets.js` (the cache, the app-storage fallback, connection splitting and migration). Tested in `tests/secrets.test.mjs`.
- The desktop self-test and `BOOTLEG_SECRETS=memory` use a store in memory, so tests never touch the real keychain. `cargo test --manifest-path src-tauri/plugin-api/Cargo.toml -- --ignored` writes and deletes one item in the real store.
- The one-item store is `Vault` in `src-tauri/plugin-api/src/secrets.rs`, tested against a fake keychain that asks like macOS does (`one_question_moves_every_old_item_into_one`, `a_no_keeps_everything_and_changes_nothing`, and others); `-- --ignored os_vault_roundtrip` runs it on the real Keychain under a test service.

## The macOS prompt

macOS asks whether an app may read a Keychain item the first time **that build** reads it. It recognizes a build by its signature: for an app signed with an Apple Developer ID that is the developer's team, so updates are trusted; for anything else (bootleg's builds are ad-hoc signed today) it is the hash of the binary, so **every new build counts as a new app**. "Always Allow" lasts until the next update.

A self-signed certificate does not help: the item's access list stores `cdhash:<hash>` for any certificate Apple did not issue (checked 2026-11-28 on macOS 27: a second build signed with the same self-signed certificate was refused like an unsigned one). Only a Developer ID removes the question, and it is also what Touch ID on the item needs; both wait for one (owner, 2026-11-28).

So bootleg keeps the question to **one per update**:
- One item for everything (above), read once at startup and kept in memory. Earlier versions kept one item per secret, which meant one prompt per secret per update, with the library loading in between. Those items are moved into the one item the first time a new version runs (macOS asks once for each of them, that time only) and deleted.
- `secret_status` looks first with prompts turned off (`SecKeychainSetUserInteractionAllowed(false)`; a refused read comes back as errSecInteractionNotAllowed or errSecAuthFailed) and reports `access: "ask"` without showing anything. The app then shows its own explanation (`src/lib/permissions-ui.js`: what the item holds, "choose Always Allow", and how many one-time prompts the move will take) and only after **Continue** calls `secret_unlock`, which lets macOS ask.
- **Nothing can make macOS ask before that Continue.** Until `secret_unlock`, every read (from JS, the link to handhelds, or a native plugin) only looks quietly; if macOS would ask, it gets "not yet" (`NOT_YET`) and tries again later (the link retries every few seconds). The first build with the one item let the link's early read through, and the person saw five prompts before the explanation (owner, 2026-11-28).
- If the person says no or chooses **Not now**, the secrets stay locked for the session: reads give nothing and nothing asks again (in JS and in Rust) until **Unlock** in *Settings → Plugins → Secrets*. Nothing is written over an item bootleg could not read.
- The same dialog lists what else macOS may ask for, and why: local network, removable volumes, the Documents / Downloads / Desktop folders and network shares, the microphone (Record plugin). It is shown once on a Mac's first run and from *Settings → Plugins → Secrets → What macOS asks*. The prompts macOS shows for those carry bootleg's reasons too (`src-tauri/Info.plist`); keep the two lists in step.

## Sent to a device (2026-11-30)
A server connection chosen on a device's page (Devices → Servers) goes to that device at each sync with its secret fields, and only those its source plugin declares, **sealed to the device's key** (device format §5a, §5b; SAFE-BOOTLEG-016). They are read from the store for that sync and not kept anywhere else on this computer. Only the device can open them; a lost card leaks nothing, unless the device keeps its key on that same card (one-card handhelds do). Revoke a token on its server if a device is lost. Decision: `docs/adr/2026-11-30-server-connections-on-devices.md`.
