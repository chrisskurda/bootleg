# Shares and players on your network: an iTunes shared library and a Rio Karma

Two source plugins for music that lives on another machine in the house: an old iTunes sharing its library, and a Rio Karma on its Ethernet dock. Both are **read-only**: bootleg lists and plays what is there, and its playlists, and never changes anything on the share or the player. Each has its own version and changelog ([iTunes shared library](../../plugins/daap/CHANGELOG.md), [Rio Karma](../../plugins/karma/CHANGELOG.md)).

Turn one on in *Settings → Plugins*, then *Settings → library → Connect a server or service…*. **Find on this network** lists what bootleg can see; picking one fills in the address. Its tracks then join that library like any server's: cached, rescanned, rated and noted in bootleg, put in your own playlists.

Requested by the owner on 2026-12-14; decisions in [PLAN.md](../PLAN.md) ("Shares and players on the network").

## iTunes shared library (`plugins/daap`, plain JS)
iTunes' "Share my library on my local network" uses DAAP (Digital Audio Access Protocol): HTTP on port 3689, announced over Bonjour as `_daap._tcp`, answers in DMAP (a tagged binary format).

- **Which shares work:**
  - **iTunes 4.0 to 6.x:** yes. From 4.2, iTunes checks a hash of every request (`Client-DAAP-Validation`). The algorithm was published in 2004 (David Hammerton, libopendaap), and bootleg has its own implementation of it, for both the 4.2 form and the 4.5+ form (which also hashes each request's number).
  - **iTunes 7.0 and later, and the Music app:** no. From 7.0 iTunes answers 403 to anything that isn't iTunes; the check involves a certificate exchange that has never been published. bootleg says so when a share answers 403. It does not try to get around the check.
  - **Other DAAP servers** (OwnTone/forked-daapd, Firefly/mt-daapd, a NAS "iTunes server"): yes; they don't check.
- **Password:** when the share has one, iTunes asks for it at every login (HTTP Basic), so bootleg keeps it, in the system keychain (never in the saved settings). This is the one way it differs from the other servers, which keep a token instead.
- **Read:** every song's title, artist, album artist, album, genre, year, track and disc number, length, size, format, bitrate and rating (iTunes' 0–100 as whole stars), and the playlists (the share's own "Library" list is left out; smart playlists come as they are at that moment).
- **Left out:** protected iTunes Store purchases (`.m4p`, FairPlay) and videos, since neither can play here. The scan says how many.
- **Playing:** DAAP shares send no CORS headers and want the validation headers on the song request too, so the desktop app plays them through its loopback media proxy (`src-tauri/src/proxy.rs`), which now sends registered request headers with a route (`api.media.proxy`). When a share forgets bootleg's session (iTunes drops idle ones), bootleg logs in again by itself.
- **iTunes' own limit:** from 4.0.1, iTunes lets at most 5 different computers use a share each day. bootleg counts as one, and can't change the limit.
- **The web build** can't read a share (no CORS, and a browser's player can't send the headers).

## Rio Karma (`plugins/karma`, JS + native)
The Karma (Rio, 2004) has an Ethernet port on its dock, and Rio Music Manager talked to it over the network with Rio's own protocol, **PEARL**: TCP port 8302, found with an SSDP search for `urn:empeg-com:protocol2` (the protocol comes from empeg, who made the Rio car players). A web page can't open that connection, so the plugin has a native part (`plugins/karma/native`, feature `plugin-karma`).

- **Connect:** dock the Karma with its Ethernet cable plugged in; its address is on the Karma under *Settings → Network*, or use *Find on this network*. A password, if one was set in Rio Music Manager: the Karma asks for it at every connection (an MD5 of its salt and the password), so it is kept in the system keychain.
- **Read:** the Karma sends every file's details as text: title, artist, album (`source`), genre, year, track number, length (ms), size, codec, bitrate, **play count and last played** (these join the play history like a server's counts, see [PLAY-HISTORY.md](../PLAY-HISTORY.md)), and its playlists (binary lists of file ids). "unTagged", which Linux upload tools wrote into empty fields, is shown as empty. "Taxi" files (the Karma's data storage) are left out.
- **Playing:** MP3, FLAC, Ogg Vorbis and WAV straight off the Karma. The native part reads the file in 128 KiB chunks under the Karma's **read** lock and registers it as a media stream (plugin spec §5.3 `Media`, served at `/s/<id>` on the loopback proxy, with Range for seeking). WMA files are listed but most systems can't play them. Ogg Vorbis depends on the system's web view (macOS gained it late): not checked yet.
- **Letting go:** one connection per Karma, shared by the scan and every stream; after 15 idle seconds bootleg releases the lock and hangs up, so the Karma's screen and Rio Music Manager are free again. Turning the plugin off lets go at once.
- **Read-only, by construction (SAFE-BOOTLEG-018):** the native client (`pearl.rs`) has a list of the commands it may send (sign-in, details, settings, read lock, release, read, hang up) and refuses everything else before a byte goes out: settings updates, prepare, write, detail updates, delete, format, device operations. The lock is only ever asked for reading. The simulated Karma counts any such command, and the tests require zero.
- **Not built:** the USB route (the Karma's disk is OMFS, which macOS can't mount), keeping copies or importing (see "Next"), writing play counts or ratings back, casting a Karma track to a DLNA device.

## Next (owner to choose)
- **Keeping copies, or importing** from either source into the library, as the iPod plugin does: archival from a Karma would read each file whole, check it against its length, and keep the Karma's play counts with it. Not built: offline copies are off for both today.
- **The Karma's USB route** would need an OMFS reader in bootleg itself.

## How it was worked out
- **DAAP validation:** the algorithm as kept in GNOME's libdmapsharing (`dmap-md5.c`), read for the facts; our MD5 and hash are written from them, and checked against libdmapsharing's own test value (`798A9D80B6F08E339603BE83E0FEAD03` for protocol 3, `test://foo`, access index 2). Which iTunes versions check what: Wikipedia, "Digital Audio Access Protocol", and the reports cited there.
- **PEARL:** libkarma 0.1.2 (`karmaLan.c`, `ssdp.c`, `properties.c`, `playlist.c`, `rio_rw.c`), read for the facts; Cliff Biffle's original PEARL notes are offline. No code from either is used or linked; see [THIRD-PARTY.md](../THIRD-PARTY.md).

## Testing
- `node plugins/daap/daap.test.mjs`: our MD5 against Node's, the hash against the published value, protocols 2 and 3, the DMAP codec and a server's content codes, and the whole source against a mock share (`tests/mock-daap.mjs`) that checks every request's validation as iTunes 4.5–6.x do: connect, scan (protected songs and videos left out), playlists, playing through the proxy with the headers, the blob fallback, an expired session, passwords (none, wrong, right), and a share that refuses everyone but iTunes. With `BOOTLEG_DAAP_URL` (and `BOOTLEG_DAAP_PASS`) it also reads a real share.
- `cargo test --manifest-path plugins/karma/native/Cargo.toml`: the client against the simulated Karma (`src/sim.rs`): sign-in and the read lock, BUSY answers, details, reading a file in chunks whatever the reader asks for, a wrong password, letting go when idle and reconnecting, escaping, and that nothing that could change a player is ever sent.
- `node plugins/karma/karma.test.mjs`: the Karma's details into tracks and playlists (escaped binary with a newline and a high byte in it), untagged fields, and the source over a mocked `api.native`.
- The desktop self-test connects the mock share and a simulated Karma (`cargo run --example sim -- <files>`), scans both, gets their playlists, and plays one track from each (through the proxy, and as a native stream) and checks it is heard.

## Hardware log
| Date | Device or share | OS | Result |
|---|---|---|---|
| 2026-12-14 | the owner's iTunes share (iTunes 4.x–6.x) | macOS 27 | not checked: the share was offline (no `_daap._tcp` answer on Bonjour) |
| 2026-12-14 | the owner's Rio Karma on its Ethernet dock | macOS 27 | not checked: no SSDP answer for `urn:empeg-com:protocol2` on the network |
