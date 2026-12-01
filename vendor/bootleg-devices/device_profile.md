# Device profile format, version 1

*Status: **final**, 2026-12-01 (owner: "Version 1 should be finished first"). Drafted 2026-11-28. Canonical here (bootleg-pod `contracts/devices/`); the desktop bootleg app carries a copy that names its source commit (`vendor/bootleg-devices/SOURCE.json`). Test cases: `profile_cases.json`, run by both repositories.*

A **device profile** describes one *kind* of player: what it is, what bootleg-pod does on it, how far that is supported, and notes for its owner. bootleg's Devices page shows the profile of each paired device beside what the device reports about itself (link protocol §6a). A profile is about the kind (every R36S running Knulli), never about one person's device: names, photos and notes for *your* device are not part of this format.

## 1. Files
* One JSON file per kind in `profiles/`, named `<id>.json`, UTF-8.
* `id`: lowercase letters, digits and hyphens, starting with a letter; unique; never reused for another kind. `generic-*` ids are the fallbacks per operating system; `storage-*` ids are storage-only types (§5).

## 2. Fields

| Field | Required | Value |
|---|---|---|
| `format` | yes | `"bootleg-device-profile"` |
| `version` | yes | `1` |
| `id` | yes | as §1, equal to the file name |
| `name` | yes | what people call it, as shown to them, e.g. `"R36S (Knulli)"` |
| `match` | yes | §3 |
| `support` | yes | `supported`, `experimental` or `untested` (§4) |
| `tier` | yes | `floor` or `full` (§4) |
| `hardware` | no | §6 |
| `features` | yes | §7 |
| `sync` | no | §5; only meaningful on storage-only types |
| `notes` | yes (may be empty) | a list of `{ "text", "source" }` (§8) |

Readers ignore fields they don't know. Writers add a field only by changing this document first.

## 3. Matching a device to its profile
A device running bootleg-pod reports `os` (`linux`, `android`, `ios`, `macos`) and `model` (link protocol §6a). `match` may hold:
* `os`: the device's `os` must equal it;
* `model`: a list of strings; the device's `model` must contain one of them, ignoring case;
* `storage: true`: a storage-only type (§5), **never** matched against a report.

The profile for a report is found in this order:
1. among profiles whose `os` fits (or that give none) and one of whose `model` strings the report's model contains: the one with the **longest** such string; on a tie, the smaller `id`;
2. otherwise, among profiles whose `os` fits and that give no `model`: the smaller `id` (the `generic-*` profile for that system);
3. otherwise none.

A report with no `os` and no `model` matches only a profile that gives neither (none ships). Matching never depends on file order.

## 4. Support and tier
* `support`: `supported` only after a dated run of bootleg-pod on real hardware of that kind, recorded in a note whose source is `measured`; `experimental`: it runs and parts were checked; `untested`: nothing checked yet. Nothing is shown as supported on a guess.
* `tier`: `floor` (lean: music, sync, the remote, streaming where there is Wi-Fi; no visualizers) or `full` (above the floor). Owner, 2026-11-28: capability, not the operating system, draws the line.

## 5. Storage-only types
A player that never reports itself (a USB or SD speaker, a car stereo, an old MP3 player) gets a profile with `"match": { "storage": true }`. The user chooses it as the **type** of that player's storage when pairing it; bootleg records the profile `id` as `kind` in `device.toml` (device format §2).

`sync` gives the settings storage starts with when it is given this type, in `device.toml` terms; choosing a type sets them once, and the user can change each afterwards:
* `codecs`: what the player plays (non-empty list); anything else is converted to `transcode_to`, or skipped when that is `""`;
* `transcode_to`: `""`, `mp3-v0`, `mp3-v2`, `mp3-320`, `mp3-256`, `mp3-192` or `mp3-128`;
* `mode`: `add`, `mirror` or `fill`; `root`: the managed folder; `stems`, `ascii`: true or false;
* `playlist`: `m3u8` or `m3u`; `max_component`: the longest file or folder name, in characters (16 to 255).

## 6. Hardware
`hardware` maps these keys, and only these, to `{ "value": <text>, "source": <source> }`:

| Key | What |
|---|---|
| `soc` | the chip (e.g. `RK3326`) |
| `memory` | working memory (e.g. `about 1 GB`) |
| `storage` | built-in storage and card slots |
| `screen` | size and resolution |
| `touch` | touch screen or not |
| `controls` | buttons, sticks, keys |
| `wifi` | Wi-Fi, built in or by adapter |
| `bluetooth` | Bluetooth |
| `audio_out` | headphone jack, speaker, USB audio, HDMI |
| `battery` | capacity or life |

## 7. Features
What bootleg-pod offers on that kind. Every key is `true` or `false`; a missing key is `false`.

| Key | Meaning |
|---|---|
| `remote` | the Remote page (control bootleg on the computer) |
| `sync_card` | sync by putting its storage in the computer (card reader, USB drive) |
| `sync_wifi` | sync over the link on a network |
| `sync_usb` | sync over the link on a USB cable (link protocol §3a; Android) |
| `streaming` | playing from servers (needs Wi-Fi) |
| `visualizers` | visualizer packs (only with tier `full`) |

## 8. Sources
Every hardware value and every note says where it comes from, in one of these forms:
* `owner, YYYY-MM-DD`: the owner said so;
* `measured, YYYY-MM-DD` or `measured, YYYY-MM-DD (what or where)`: checked in this project on the hardware;
* `measured, <path>`: a measurement recorded in a project document (e.g. `measured, docs/SPIKE.md`);
* `from memory (unverified)`: believed but not checked; shown as such.

## 9. Compatibility and changes
* Version 1 changes only compatibly: new optional fields, new hardware or feature keys, new profiles. Readers ignore what they don't know. An incompatible change is version 2.
* 2026-11-28: draft (fields, matching by first match, storage-only types and `sync`).
* 2026-12-01: final. Exact matching order (§3: the longest model string, then `id`; no file order); the hardware keys (§6) and feature keys (§7) are fixed lists, and `sync_usb` is new; the source forms (§8); `profile_cases.json`.
