# Play history

**Status:** built in part, 2026-12-04. Device sync and playback on this computer fill it; nothing shows it yet. Plan and decisions: [PLAN.md](PLAN.md), "Roadmap: play counts".

## What is kept
Code: `src/lib/play-history.js`. Tests: `tests/play-history.test.mjs`, `tests/devices.test.mjs`.

- **Events:** one entry per play or skip: `{ id, ts, key, type, player, … }`.
  - `ts` is unix milliseconds, `key` the track key, `type` `play` or `skip`, `player` the player's id (from its outbox file name).
  - Everything else the player wrote is kept, known or not: `path`, `seconds`, `complete`, `clock`, `medium`.
  - `id` is `ts|type|key`, so reading the same event again stores it once.
- **This computer's entries** also have `title`, `artist`, `album`, `duration`, `startedAt`, `seconds` (heard) and `complete`; their `player` is `desktop-…`, made once per installation. A play is stored the moment it counts and written over when the listen ends.
- **Date added:** `{ key, added, estimated }` per track. While a library folder or server connection is new to the history, its tracks take their file's time (`estimated`); anything that appears afterwards is dated then.
- **Held:** player events bootleg could not apply (a rating, note or tag change for a file it doesn't know, a playlist with unknown tracks, a newer event type): `{ player, event }`, the event as written. Nothing applies them yet.

## The play rule
Written in bootleg-pod's device format (§6, "Plays and skips"). Here: `src/lib/listening.js`; the shared cases are copied in `vendor/bootleg-listening/` and run by `tests/listening.test.mjs`. Music videos are not recorded.

## Rules
- Events are only added (except that this computer finishes its own entry). Nothing removes them yet; a way to see and clear them is planned.
- A history write never moves a notes record's `updated` time, which decides whose rating is newer.
- A player's copy is removed only after `mergeOutbox` returns, and it throws if the history can't be written.
- Entries follow a file whose key changes (`NotesStore.rekey`).

## Where it rests
This is a record of what you listened to and when.
- In the app: IndexedDB database `bootleg-plays`.
- In a file you export: *Export notes* adds `history: { events, held, added }`, an additive `bootleg-notes` v1 field. Importing adds what is new, and keeps the earlier date added.
- Not copied to devices: `notes.json` on a device carries no history.
