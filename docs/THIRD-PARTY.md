# Third-party code in the desktop app

*Started 2026-11-28 with the MP3 encoder; the full list of Rust and npm dependencies in the bundles is still a listed gap (AGENTS.md, Contract gaps, §6 License Compatibility).*

## LAME (MP3 encoder)

* **What:** LAME, linked statically into the desktop app through the Rust crates `mp3lame-encoder` and `mp3lame-sys` (both LGPL-3.0), which build LAME from the source they carry. Used only to convert tracks for players that can't play their format (`src-tauri/src/transcode.rs`).
* **Licence:** LAME is under the GNU Lesser General Public License, version 2 or later; the wrapper crates are LGPL-3.0. bootleg itself stays MIT.
* **Your rights under the LGPL:** you may replace LAME with a modified version. bootleg is open source, so the way to do that is to rebuild it: point `mp3lame-sys` at your LAME (a `[patch.crates-io]` entry in `src-tauri/Cargo.toml`, or the crate's own options for a system library) and run `npx tauri build`. The LAME source used is the one in the `mp3lame-sys` crate at the version in `src-tauri/Cargo.lock`.
* **Where:** https://lame.sourceforge.io (LAME), https://crates.io/crates/mp3lame-encoder, https://crates.io/crates/mp3lame-sys.

## symphonia (audio decoding)

* Pure Rust, MPL-2.0, used unmodified from crates.io for decoding before conversion (and by the checker and AcoustID plugins).

## Protocols implemented from published descriptions (no code copied)

* **DAAP request validation** (`plugins/daap/daap-logic.js`): the hash old iTunes (4.2 to 6.x) checks on every request, written for bootleg from the algorithm David Hammerton published with libopendaap (2004), as kept in GNOME's libdmapsharing (LGPL-2.1, https://gitlab.gnome.org/GNOME/libdmapsharing). The constants and strings in it are facts of the protocol; the MD5 is our own. Checked against libdmapsharing's own test value.
* **PEARL, the Rio Karma's network protocol** (`plugins/karma/native/src/pearl.rs`): written for bootleg from Cliff Biffle's protocol notes and libkarma's behaviour (GPL-2.0, https://www.freakysoft.de/libkarma/). No libkarma code is used or linked.
* **md-5** (MIT/Apache-2.0, crates.io), for the Karma's sign-in; it was already in the app through other crates.
