# Device profile format, version 1

*Status: draft, 2026-11-28. Canonical here (bootleg-pod `contracts/devices/`); the desktop bootleg app carries a copy that names its source commit.*

A **device profile** describes one kind of player: what it is, what bootleg-pod does well on it, how far it is supported, and notes for its owner. bootleg's Devices page shows the profile of each paired device beside what the device reports about itself (link protocol §6a). Profiles are data files, one per kind, in `profiles/`.

```json
{
  "format": "bootleg-device-profile", "version": 1,
  "id": "r36s-knulli",
  "name": "R36S (Knulli)",
  "match": { "os": "linux", "model": ["R36S", "RG351MP"] },
  "support": "experimental",
  "tier": "floor",
  "hardware": { "soc": { "value": "RK3326", "source": "owner" } },
  "features": { "remote": true, "sync_card": true, "sync_wifi": true, "streaming": true, "visualizers": false },
  "notes": [ { "text": "…", "source": "owner, 2026-11-28" } ]
}
```

* **match**: a device matches when its reported `os` equals `match.os` (if given) and its reported `model` contains one of `match.model` (case-insensitive). The first matching profile wins; `generic-*` profiles have no model and match last.
* **support**: `supported` (checked on the hardware, recorded with a date), `experimental` (runs, partly checked), `untested`. Nothing is `supported` without a dated run on real hardware.
* **tier**: `floor` (lean: no visualizers; music and streaming only) or `full` (above the floor). Owner, 2026-11-28: capability, not the operating system, draws the line.
* **features**: what pod offers there. `streaming` needs Wi-Fi; `visualizers` only on `full`.
* Every fact and note carries a **source**: `owner` (stated by the owner, with a date), `measured` (in this project, with where), or `from memory (unverified)`.
* **Storage-only players** (2026-11-28, compatible addition): a player that never reports itself (a USB/SD speaker, a car stereo, an old MP3 player) gets a profile with `"match": { "storage": true }`. It is never matched against a device's report; the user chooses it as the device's **type** when pairing its storage, and bootleg records the profile `id` as `kind` in `device.toml`.
* **sync** (optional; mostly for storage-only types): the settings a medium starts with when it is given this type, in `device.toml` terms: `codecs` (what the player plays; anything else is converted to `transcode_to`, or skipped when that is empty), `transcode_to` (`mp3-v0`, `mp3-v2`, `mp3-320`, `mp3-256`, `mp3-192`, `mp3-128`, or `""`), `mode` (`add`, `mirror`, `fill`), `root`, `stems`, `ascii`, `playlist` (`m3u8` or `m3u`), `max_component`. Choosing a type sets these once; the user can change each afterwards.
* Readers ignore fields they don't know. `version` changes only for an incompatible change.
