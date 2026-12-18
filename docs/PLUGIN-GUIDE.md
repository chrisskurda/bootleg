# Writing a bootleg plugin

*Draft, 2026-12-17. For a third party who wants to add a source, a metadata provider or a page. No third-party plugin exists yet and bootleg has no way to install one: today a plugin is added by putting it in `plugins/` and building the app (`docs/PLUGIN-SPEC.md` §0). This guide is the shape to write it in. The rules are in `docs/PLUGIN-SPEC.md`; this file does not repeat them.*

Start from the reference plugin that matches what you are adding, copy its folder, and change the names.

| You are adding | Registers with | Copy | Native variant |
|---|---|---|---|
| A **provider**: facts, covers or tag suggestions for an album | `api.metadata.register(provider)` | `plugins/musicbrainz` | `plugins/acoustid` (identifies by audio, work done in Rust) |
| A **source**: a server or share whose music joins the library | `api.sources.register(source)` | `plugins/jellyfin` | `plugins/karma` (speaks a device protocol in Rust) |
| A **page**: its own screen, with settings and secrets | `api.ui.addView(...)`, `api.listening`, `api.secrets` | `plugins/scrobble` | `plugins/checker`, `plugins/ipod` (a page driving a native job) |

## The layout, in every reference plugin

```
plugins/<id>/
  plugin.json        manifest: spec, id, name, version, description, entry, provides, settings, platforms
  index.js           activate(api): register, return { stop, status }. No logic.
  <id>-logic.js      pure functions: URLs, parsing, scoring, state. No DOM, no globals.
  <id>.test.mjs      runs the logic and activate() against a fake api
  CHANGELOG.md
  native/            only if it needs Rust
```

## The three rules the references follow

1. **`index.js` only wires.** `activate(api)` builds the thing from the logic file, registers it, and returns `{ stop, status }`. `stop` is what `register` returned; `status` is one line telling the person where to find the plugin.
2. **Everything goes through `api`.** Network is `api.net.fetch`, secrets are `api.secrets`, settings are `api.settings`. A plugin does not import app code and does not touch `window`, `fetch` or storage.
3. **Off means unloaded.** Nothing of yours runs until the person turns the plugin on in Settings → Features; when they turn it off, `stop()` is called and nothing of yours is left registered. Do not do work at import time.

## What each shape must provide

* **Provider** (`musicbrainz/index.js`, 31 lines): an object `{ id, name, lookup(query, { signal }) }`. `lookup` returns candidates (a `score`, the facts, optional cover and tags); the person picks one in the album pane. Respect `signal`, rate-limit your own requests, and send a `User-Agent` that names bootleg and its version (`api.platform.appVersion`).
* **Source** (`jellyfin/index.js`, 9 lines): the source object built by `jellyfin-logic.js`: connection fields, sign-in, listing, a playable address per track. Secrets named in the connection never go in `plugin.json` or settings; see `docs/SECRETS.md`. `docs/SOURCE-PLUGINS.md` is the contract.
* **Page** (`scrobble/index.js`): `api.ui.addView({ title, mount(el) })` and your settings in `plugin.json` (`type: secret | bool | …`). Anything that sends data off the computer (scrobbling is one) is off by default and says what it sends.

## Manifest and platforms

`provides` lists what you register (`metadata`, `source`, `view`). `platforms` says, for each of `macos`, `linux`, `windows` and `web`, whether it works there; a new plugin is `experimental` until it has a hardware or server log row (`docs/PLUGIN-SPEC.md` §4, §7). An experimental plugin asks for a confirmation before it can be turned on.

## Tests

`<id>.test.mjs` is a plain Node script: it tests the logic file with fixtures and calls `activate` with a fake `api`, checking what was registered and that `stop` removes it. Add it to the `test` script in `package.json`. No test may touch a real server or the real keychain.

## What is not here yet

Installing from a file or a catalog, signing, version ranges (`requires`), and a stable list of `api.*` members promised not to change. Until those exist a plugin is built into the app with it, and every plugin is as current as the app release it ships in (`docs/UPDATES.md`, draft).
