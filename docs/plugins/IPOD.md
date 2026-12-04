# iPod plugin (import)

`plugins/ipod`: a JS page plus a native part (`plugins/ipod/native`, crate `bootleg-plugin-ipod`, Cargo feature `plugin-ipod`), plugin spec 2.0. Its own version and [CHANGELOG](../../plugins/ipod/CHANGELOG.md). Desktop only. Experimental on every platform until the hardware log below has rows for it. In the default build, off until turned on (SAFE-BOOTLEG-005).

Status (2026-12-03): **import built, unreleased**, on branch `ipod-import`. Writing to an iPod (sync) is the later half of [the roadmap](../PLAN.md#roadmap-ipod-plugin-experimental-no-guarantees) and is not started.

## Using it
Turn it on in *Settings → Plugins*. On the **iPod** page:
1. Pick the iPod. Connected iPods are found among the drives bootleg sees. **Choose a folder…** takes a copy of an iPod instead (a folder holding `iPod_Control`).
2. The page reads the iPod's music database and shows the counts: what will be copied, and what stays behind and why.
3. **Import** copies the tracks into the library folder (the first library folder, or one you choose), named `Album Artist/Album/NN Title.ext` as the CD plugin names rips.

## What comes across
- **Every track that isn't copy-protected**, byte for byte. The file is unchanged, so its own tags come along.
- **Its rating**, but only for a recording that has no rating in bootleg yet. Your own rating always wins.
- **Its play counts**: plays, skips, last played, last skipped and date added. They are stored per source in the notes record's `plays` list, ahead of play counts becoming a feature ([PLAN.md](../PLAN.md), "Roadmap: play counts"). Importing the same iPod again replaces its own entry, so nothing is counted twice. A "Play Counts" file the iPod wrote since its last sync is added in.
- **Where it came from**: provenance `source: iPod import`, dated by the date it was added to the iPod. Also the tag `imported:ipod`.

## What stays behind
- **Copy-protected tracks**: iTunes Store purchases with Apple's FairPlay protection (`.m4p`, or a buyer id in the database), and Audible books. They play only in Apple's software. They are counted, never copied.
- **Videos**: music videos and TV shows.
- **Tracks already in the library**: same artist, album and title (ignoring case and accents), and a length within 2 s. Skipped by default; a checkbox copies them anyway.
- **Not yet:** playlists (they are read and shown, not created), artwork from the iPod's own artwork database, and on-the-go playlists.

## Rules
- **The iPod is never written to** (SAFE-BOOTLEG-017): every file on it is opened read-only. `tests/import.rs` imports from a read-only folder and checks that every file is unchanged afterwards.
- **Every copy is checked.** The iPod's file is hashed as it is read. The copy goes to a temporary name, is flushed, read back past the OS cache (SAFE-BOOTLEG-003) and compared, and only then takes its name.
- **No file is ever replaced.** A taken name becomes "name (2)".
- **A track's location comes from the device**, so it is followed one plain name at a time inside the iPod's folder. `..`, roots and symbolic links are refused.
- **One failing file is that file's error.** But if three reads from the iPod fail in a row, the iPod has stopped answering (unplugged, or reset), and the import stops and says so. The page says how many tracks were not tried. Importing again skips what was already copied.
- **What was copied always enters the library**, after a cancel or a stop too.

## Which iPods
- **Read:** click-wheel iPods with an `iTunesDB`: 1st to 6th generation, iPod classic, mini, nano 1st to 4th generation, shuffles. Older databases have shorter records, and fields they lack read as absent.
- **Refused with a reason:**
  - nano 5th generation and later keep a compressed `iTunesCDB` and SQLite files;
  - an iPhone or iPod touch library (`iTunes_Control`) is reached over Apple's file service, not as a disk.
- **Formats:** FAT (Windows-formatted) and HFS+ (Mac-formatted) iPods are both read by the operating system, so import works on either. Writing to an HFS+ iPod from Linux is the open question for sync, not for import.

## Times
The iPod stores times as **wall-clock readings in the time zone of the computer that last synced it**, not as instants. This was checked against Finder's log of the same database on 2026-12-03. The page reads them in this computer's time zone, which is the best guess there is. It records that zone with each play-count entry (`timeZone`).

## macOS: Finder's iPod agent
Plugging an iPod into a Mac starts Finder's iPod agent (`AMPDevicesAgent`). Observed on macOS 27, 2026-12-03:
- It rewrites the iPod's database and preferences even with nothing set to sync.
- It ejects the iPod about 20 s later when Apple's device registration fails.
- Disabling it with `launchctl` doesn't keep it away: Finder or Music start it again.
- Mounting the iPod hidden (`nobrowse`) doesn't help either: the agent tracks the device.
- What does work:
  - mounting **read-only**, so its writes fail;
  - **refusing its eject** with a DiskArbitration approval callback.

Details are in [PLAN.md](../PLAN.md#roadmap-ipod-plugin-experimental-no-guarantees).

**During an import, bootleg refuses other apps' unmount and eject of that iPod** (built 2026-12-03, `native/src/guard/`).
- A DiskArbitration approval callback on its own thread refuses that iPod's partition and its whole disk. Finder's alert says "bootleg is copying music from this iPod".
- The hold is a value that ends with the job (done, failed, cancelled or crashed).
- Only a mounted volume is held: a folder holding a copy of an iPod is not, so this Mac's own disk is never held.
- If the hold can't be taken, the import still runs (it only reads) and logs a warning.
- Checked with real DiskArbitration on a throwaway disk image: `diskutil eject` was refused while held and worked after release. Planting a fault (approve everything) made that test fail. **Not yet checked with the iPod itself.**

**Not built yet** (agreed 2026-12-03): a setting, **off by default**, "Protect iPods from Finder while bootleg is open". It mounts every iPod read-only before Finder gets to it, so the agent can't rewrite its database.

## The format
- **Records:** `mhbd` → `mhsd` → `mhlt`/`mhit`/`mhod` (tracks) and `mhlp`/`mhyp`/`mhip` (playlists). The layout follows the iPodLinux wiki's iTunesDB page. Each field offset is a named constant in `native/src/itunesdb/track.rs`. They were checked on 2026-12-03 against a real database (793 tracks, version 0x75, as rewritten by macOS 27's Finder):
  - the reader's counts matched an independent survey script;
  - one track's last-played time matched Finder's log.
- **Total plays** are at 0x50. 0x54 holds the plays the last sync added.
- **Unverified:** the "Play Counts" file layout is from memory. No real file was available, because Finder had already folded it in. A zero rating in it is treated as "unchanged".

## Tests
- `cargo test --manifest-path plugins/ipod/native/Cargo.toml`. It covers:
  - the reader on generated databases: strings, old short headers, playlists, play counts;
  - a database cut at every length, and 5,000 randomly damaged ones, all without a crash;
  - import from generated iPod folders: read-only and unchanged, names, never replacing, no path escape, the stop when the iPod goes away, cancel.
- `BOOTLEG_IPOD_FIXTURE=<copy of an iPod> cargo test --manifest-path plugins/ipod/native/Cargo.toml -- --ignored` checks a real database. Such a copy holds personal data and never goes into git.
- `node plugins/ipod/ipod.test.mjs`: matching, times, annotations, counts, and the page driving an import (and a cancelled one) against a mocked native part.
- Desktop self-test: `selfTestIpod` imports from a generated iPod (`examples/make_fixture.rs`, made by `scripts/selftest.sh`) and checks the rating and play counts in the notes store.
- macOS: `cargo test --manifest-path plugins/ipod/native/Cargo.toml --lib -- --ignored macos_guard` attaches a throwaway disk image and checks that the eject guard refuses `diskutil eject` while held.
- `cargo run --example inspect -- <iPod or copy>` prints what an import would do, as counts. It writes nothing.

## Hardware log
| Date | iPod | Format | OS | How | Result |
|---|---|---|---|---|---|
| 2026-12-03 | nano, USB id 05ac:1260; Finder reported family 9, firmware 1.1.1. The model "nano 2nd generation" is from memory | FAT32, 4 GB | macOS 27.3 | the native reader (`inspect`, the opt-in test) on a **copy** of the iPod, not through the app | Database read: 793 tracks, 32 protected, 112 rated, 788 played, 2 playlists. The plan copies 514 and skips 247 with no file in the copy and 32 protected. **The plugin has not yet imported from the live iPod or through the app.** |
