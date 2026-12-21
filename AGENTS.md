# bootleg — Repository Contract

**Layer:** repository. **Project:** bootleg. **Context:** personal.
**Global contract:** `CONTRACT.md` in the owner's `agents.md` repository on the home remote (the context profile gives its address; beside this checkout it is `../agents.md`). Read it first. Anything not mentioned here is inherited unchanged. This repository is public, so the home remote's address is deliberately not written in this file.
**Contract version checked:** `2.1.0` (2026-12-04)
**Size cap:** keep this file under about 400 lines; move deep specifications into `docs/` or directory-scoped `AGENTS.md` files and link to them.

**Project contract:** `projects/bootleg.md` in the same `agents.md` repository (since 2026-12-04): every version of bootleg across its repositories with its tier, the build hosts, the home of each shared spec, and the project's decisions. It is kept there, not here, because this repository is public.

## What this is
A music player for large libraries: a web app (`src/`, plain ES modules, no bundler) that also runs as a desktop app through Tauri 2 (`src-tauri/`, Rust) on macOS, Linux, and Windows. It plays ordinary files and stem sets, hosts visualizer packs from the vendored bootleg-vizualizer, syncs to portable players through the vendored `bootleg-sync` crate, and loads plugins (`plugins/`, spec 2.0 draft) and spec 1 extensions (`extensions/`). Parts a person can turn off but that are core code (CD, Record, Equalizer) live in `src/features/` with their Rust parts in `src-tauri/features/`; the model is `docs/PLUGIN-SPEC.md` §0. State as of commit `a022fdb` (2026-11-28): app version 0.6.0 is the last tag; a large `[Unreleased]` section sits on `main`. **Production** is the public repository on the public host and the desktop builds its CI attaches to `v*` tags; a push to `origin` reaches the public host at once (see Kickoff answers).

## Quick Command Matrix
*Run from the repository root. There is no Makefile; `package.json` scripts are the task runner.*
* **Install / Setup:** `npm install` (CI uses `npm ci`). Tests also need Chrome and `ffmpeg`; the desktop build needs Rust.
* **Lint & Typecheck:** none yet
* **Unit Tests:** `npm test` (version check, unit tests, plugin tests, and the browser end-to-end test, as one hand-listed chain)
* **Native tests (run by CI, not by `npm test`):** `cargo test --manifest-path src-tauri/features/cd/Cargo.toml`, the same for `src-tauri/features/capture`, `plugins/checker/native`, `plugins/acoustid/native`, `plugins/ipod/native`, `plugins/karma/native`, and `cargo test --manifest-path src-tauri/plugin-api/Cargo.toml`
* **Live Dev Integration Tests:** `scripts/selftest.sh <built app binary>` (headless desktop self-test against generated fixtures and local mock servers); `scripts/linux/test.sh` (the same in a Linux container)
* **Performance budget:** `npm run perf`
* **Full Build:** `./build.sh --all`: none yet (gap 19). Today: `scripts/release-build.sh` (the desktop app for this host, with tests, native tests, the self-test and a release manifest in `release/`; on a Mac it also replaces `/Applications/bootleg.app`, `--no-install` skips that); `pwsh scripts/release-build.ps1` on Windows; `npm run release:all` for the whole release set across repositories (`docs/RELEASING.md`). Development builds: `npm run build` (web app into `dist/`), `npx tauri build` (desktop app). Each target's command is in Build targets below.
* **Whole gate (everything CI runs):** none yet as one command. CI (`.github/workflows/build.yml`) runs `npm test`, `npm run perf`, `npx tauri build --bundles <per OS>`, the five `cargo test` lines above, then `scripts/selftest.sh`.
* **Environment check:** none yet
* **Version consistency:** `npm run check:version`
* **Run:** `npm run dev` (build, then serve the web app on loopback port 8800)
* **Other:** `npm run demo-library`, `npm run screenshots`

## Build targets
Tiers: contract §7 Target Tiers, set by the owner on 2026-12-04 (project contract, Decision log). Host and toolchain lists per system are in `docs/RELEASING.md`. "Last built" is read from `release/release-manifest.json`; no reference-device run is recorded beyond that manifest's self-test (gap 20).

| Target | Tier | Build command (today) | Build host and toolchain | Output | Reaches its device by | Reference device | Last built |
|---|---|---|---|---|---|---|---|
| `macos-universal` | 1 | none yet: `scripts/release-build.sh` builds the Apple silicon app only | development Mac: Node 22+, Rust, ffmpeg, Chrome; universal also needs the `x86_64-apple-darwin` target, with the native plugins built for it | `release/bootleg-<version>-macos-arm64.zip` | on the Mac that built it, the script replaces `/Applications/bootleg.app` (the old copy goes to the Trash) | development Mac (Apple silicon); the Intel half only under Rosetta | Apple silicon: 2026-12-03, 0.6.0, `213ae96`, all six steps passed (install, tests, native tests, build, self-test, package) |
| `linux-x64` | 1 | `scripts/release-build.sh` on an amd64 Linux host; CI (Ubuntu 22.04) on a `v*` tag | Node 22+, Rust, Chrome, the packages listed in `docs/RELEASING.md` | `release/bootleg-<version>-linux-x64.deb` and `.AppImage` | install the `.deb`, or run the AppImage | Debian desktop | never built outside CI |
| `linux-arm64` | 1 | none yet | Docker on the development Mac (native arm64), same packages | | | not yet named | never built |
| `windows-x64` | 2 | `pwsh scripts/release-build.ps1`; CI on a `v*` tag | Windows VM (cross-compiled from arm64): Node, Rust with MSVC, Visual Studio C++ build tools, WebView2, ffmpeg, Chrome, PowerShell 7, Git for Windows | `release\bootleg-<version>-windows-x64-setup.exe`, unsigned | run the installer | Windows VM, under x64 emulation | never built outside CI; the VM is ready since 2026-12-04 (project contract, Build hosts) |
| `windows-arm64` | 2 | none yet | Windows VM | | | Windows VM | never built |
| web app | not yet tiered | `npm run build` (`npm run dev` serves it on loopback port 8800) | Node | `dist/` | | a browser | |

## Playbooks that apply
* **publishing-and-mirrors** — the repository is marked public (context profile, 2026-11-28) and its CI attaches builds to public releases.
* **forks-and-vendoring** — carries three vendored trees: `vendor/bootleg-vizualizer/` and `vendor/bootleg-sync/` (both `git subtree`), and `vendor/bootleg-ui/` (a file copy made by `scripts/vendor-ui.mjs`, with its source commit and file hashes in `SOURCE.json`).
* **data-formats-and-saves** — defines the plugin spec, the stem format version 1, the `bootleg-notes` v1 export, and a persistent library cache; reads and writes device format 1; has hardware-facing plugins with simulator backends.
* **equivalence-and-performance** — a performance pass is in progress (`a022fdb`, 2026-11-28) against the budget in `tests/perf.mjs`.

Looked at and not listed: deploy-backup-operations (nothing here runs on a server; the user's notes database lives in the installed app), provenance-and-clean-room (no third-party material is committed; the demo library is synthetic), unattended-runs and migration (not determinable from the repository).

## Local rule documents
They stay where they are; this layer does not restate them.
* `CONTRIBUTING.md` — changelog, SemVer, release steps, test commands.
* `docs/PLUGIN-SPEC.md` — plugin spec 2.0 (draft, partly implemented): manifest, native backends, platform support levels, hardware log, device handlers.
* `docs/UPDATES.md` — versions and updates (draft, nothing built): the component version table, compatibility ranges, signed update index.
* `docs/EXTENSIONS.md`, `docs/SOURCE-PLUGINS.md` — spec 1 extension API and the source/output contracts.
* `docs/SECRETS.md` — where secrets rest and how plugins reach them.
* `docs/STEM-FORMAT.md` — stem format version 1 (versions 2 and 3 live in bootleg-stemserver's `contracts/song_format.md`).
* `docs/VIDEOS.md`, `docs/plugins/*.md` — per-feature and per-plugin rules, including each plugin's hardware log.
* `docs/THEMES.md` — how the app uses themes and skins, the decisions, and the plan for the skinning tool, other platforms, device tabs, and device profiles. The formats themselves are `vendor/bootleg-ui/theme_format.md` and `skin_format.md` (canonical in bootleg-pod's `contracts/ui/`).
* `docs/PLAN.md` — design notes, dated decisions, status. The only decision record in the repository.
* `docs/RELEASING.md` — release builds: `npm run release:all`, each host's requirements, importing builds made elsewhere, publishing.
* `vendor/bootleg-vizualizer/VENDORING.md`, `vendor/bootleg-sync/README.md` — how each vendored tree is meant to be updated.

## Overrides
**Override [§1 Atomic Commits]:** Commit subjects are plain sentences or `scope: sentence`; Conventional Commits prefixes are not used.
**Reason:** the whole history is written this way. **Approved:** owner, 2026-11-28.

**Proposed override [§5 Zero Hardcoded User-Facing Strings / Modular i18n Packs]:** user-facing text is written inline in `src/` and the plugins; there are no locale files.
**Reason:** the app has been English-only since 0.1.0 and localization intent has never been asked. If the owner wants localization, this becomes a gap instead. **Approved:** pending owner (agent-proposed, 2026-11-28)

**Proposed override [§7 Single Source of Truth]:** root `package.json` scripts are the canonical task runner; there is no `Makefile`.
**Reason:** already what README, CONTRIBUTING, and CI use (the contract allows root package scripts; recorded so nobody adds a second runner). **Approved:** pending owner (agent-proposed, 2026-11-28)

**Proposed override [§8 Component Version Table]:** native plugins are compiled into the app and extensions ship with it; their versions change only with an app release until the update index in `docs/UPDATES.md` exists.
**Reason:** stated in `docs/UPDATES.md` §2 and §4. **Approved:** pending owner (agent-proposed, 2026-11-28)

## Kickoff answers
| Question | Answer |
|---|---|
| Versioning and changelog | SemVer and Keep a Changelog; while 0.x a breaking change bumps MINOR (`CONTRIBUTING.md`). Plugins and extensions carry their own versions (`docs/UPDATES.md`, draft). |
| Update channel; what a push triggers | No updater is built (`docs/UPDATES.md` plans a signed index). Every push to any branch runs CI; a `v*` tag makes CI attach desktop builds to a public release. `origin` has two push addresses, so one push goes to the home remote and the public host together. |
| Home remote and public mark | Home remote first (owner, 2026-11-28). Marked public by the owner (context profile, 2026-11-28). |
| Commit / push / publish rules | Subjects plain or `scope: sentence`, body with cause and verification (owner, 2026-11-28). Push and publish approvals: inherited from the contract; because of the double push address every push is a publish. |
| Test environments | Generated fixtures, local mock servers (`tests/mock-*.mjs`), simulator backends, an in-memory profile for the self-test. Real hardware: per-plugin hardware logs in `docs/plugins/`. |
| What is production | The public repository and its tagged release builds. Anything further: not yet asked. |
| Installed copy versus working tree | On a Mac, `scripts/release-build.sh` replaces `/Applications/bootleg.app` with the build it made; the previous copy goes to the Trash (owner, 2026-11-28, `docs/RELEASING.md`). |
| Targets and weakest device | See Build targets: `macos-universal`, `linux-x64`, `linux-arm64` (tier 1), `windows-x64`, `windows-arm64` (tier 2) (owner, 2026-12-04). Weakest device: not yet asked (the perf test throttles the CPU 4× as a stand-in). Phones and handhelds are bootleg-pod's targets. |
| License and attribution | MIT (`LICENSE`). Third-party notices policy: not yet asked. |
| Naming table | below, collected from the repository; never agreed as a table |
| Organization-managed machines | not yet asked |
| Disk budget | not yet asked |
| Sibling products | bootleg-pod (handheld), bootleg-bridge-thing (Car Thing remote), bootleg Composer, the stem server; a mobile profile of this codebase is planned (`docs/PLAN.md`). |
| Localization | not yet asked |
| Spelling variant | US English for new text; existing British spelling is a listed gap, not converted; shipped format keys never change (owner, 2026-11-28). |
| What the agent may do on the owner's machine | not yet asked |

## Naming table
| Namespace | Value |
|---|---|
| Display name | bootleg (wordmark: "boot" plain, "leg" bold) |
| Load-bearing identifier | `org.skurda.bootleg` (Tauri `identifier`; also the keychain service name) |
| Package / crate names | `bootleg` (npm and Cargo), `bootleg-plugin-api` (`src-tauri/plugin-api`) |
| Configuration and data directory | the operating system's app-data folder for the identifier; IndexedDB inside the webview. No path is defined in the repository. |
| Keychain account names | `source/<plugin>/<connection>`, `plugin/<id>/<name>`, `link/identity` (this computer's link key) |
| Environment variable prefix | `BOOTLEG_` (`BOOTLEG_SELFTEST*`, `BOOTLEG_SECRETS`, `BOOTLEG_CD_*`, `BOOTLEG_CAPTURE_*`, `BOOTLEG_CHECK_OFFLINE`, `BOOTLEG_LAN_LOG`, `BOOTLEG_JELLYFIN_*`, `BOOTLEG_PLEX_URL`, `BOOTLEG_DAAP_URL`, `BOOTLEG_DAAP_PASS`); `SELFTEST_ALLOW_NO_AUTOPLAY` is the one without it |
| Ports | 8800 dev server (loopback, `scripts/serve.mjs`); 8899 Car Thing bridge (the extension dials out); 8897 bootleg-pod players' link (dialled out; found by mDNS `_bootleg-link._tcp`); LAN media server and media proxy take an ephemeral port; 8766 is the stem server's; dialled out to: 3689 iTunes shares (DAAP, found by mDNS `_daap._tcp`), 8302 a Rio Karma's dock (PEARL, found by SSDP `urn:empeg-com:protocol2`) |
| Tag patterns | `v<x.y.z>` (app); `plugin/<id>/v…` and `ext/<id>/v…` are planned in `docs/UPDATES.md` and not in use |
| On removable media | `.bootleg/` at the volume root; managed folder default `Music/bootleg` |
| File formats | `bootleg-stem` (manifest `format`), `.bstem`, `.bsong`, `bootleg-notes` v1 |
| IndexedDB databases | `bootleg-notes`, `bootleg-plays` (play history), `bootleg-now` |
| Plugin and extension ids | `acoustid`, `checker`, `daap`, `ipod`, `jellyfin`, `karma`, `musicbrainz`, `plex`, `scrobble`; `bridge-thing`. Core features (`src/features/`): `cd`, `capture`, `equalizer`; the Tauri plugin and Cargo feature names of the first two (`bootleg-cd`, `plugin-cd`, …) did not change. |

## Component version table
Copied from `docs/UPDATES.md` §1 and the manifests at `a022fdb`. No check enforces any row except the first.
| Component | Version | Version file | Changelog | Tag |
|---|---|---|---|---|
| App | 0.6.0 | `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (checked by `scripts/check-version.mjs`) | `CHANGELOG.md` | `v0.6.0` |
| Plugin spec | 2.0 | `PLUGIN_SPEC` in `src/lib/extensions.js`; `SPEC` in `src-tauri/plugin-api/src/lib.rs` | `docs/PLUGIN-SPEC.md` §1 | none |
| Nine plugins | 0.1.0 each | `plugins/<id>/plugin.json` | `plugins/<id>/CHANGELOG.md` | none yet |
| Extension `bridge-thing` | 0.2.0 | `extensions/bridge-thing/extension.json` | none | none yet |
| Vendored bootleg-vizualizer | 0.10.1 | `vendor/bootleg-vizualizer/VERSION` | its own | annotated tag `v0.10.1` upstream (local, not pushed, 2026-11-28) |
| Vendored theme and skin formats, standard themes and skins | each format 1 | `vendor/bootleg-ui/SOURCE.json` (source commit); `THEME_VERSION` in `src/lib/themes.js`, `SKIN_VERSION` in `src/lib/skins.js` | bootleg-pod's | upstream has no tags |
| Vendored bootleg-sync | 0.1.0 | `vendor/bootleg-sync/Cargo.toml` | bootleg-pod's | upstream has no tags |
| Vendored play-rule test cases | listening cases format 1 | `vendor/bootleg-listening/SOURCE.json` (source commit) | bootleg-pod's | upstream has no tags |
| Vendored headphone EQ profiles | headphone EQ format 1 (draft) | `vendor/bootleg-headphones/SOURCE.json` (source commit) | bootleg-pod's | upstream has no tags |
| Vendored device profiles | device profile format 1 | `vendor/bootleg-devices/SOURCE.json` (source commit) | bootleg-pod's | upstream has no tags |
| Vendored bootleg-link | 0.4.0 (link protocol 1.3) | `vendor/bootleg-link/Cargo.toml` | bootleg-pod's | upstream has no tags; source commit in the vendoring commit message |

## Glossary
| Canonical name | Meaning | Aliases |
|---|---|---|
| stem set | one piece of music delivered as stems plus a mix; one library item | stem render, render, set |
| plugin | a spec 2.0 package under `plugins/<id>/` | |
| core feature | a part of the app that a person can turn off in Settings → Features, written as core code under `src/features/<id>/` (CD, Record, Equalizer); it follows no plugin spec | feature |
| extension | a spec 1, JS-only add-on under `extensions/<id>/` | spec 1 plugin |
| source plugin | supplies library tracks (Subsonic, stem server, Jellyfin, Plex, an iTunes share, a Rio Karma) | source, connection |
| pack | a visualizer from bootleg-vizualizer | visualizer pack |
| medium | a paired card or drive, identified by the id in its `device.toml`; **user-facing text says "device"** (owner, 2026-11-28) | card, playback medium, device |
| player | the hardware a medium is used in | device |
| self-test | the headless desktop run started with `BOOTLEG_SELFTEST` | desktop self-test |
| stem server | bootleg-stemserver, a library source | bootleg stem server |
| music server | the machine that runs the stem server and the engine (context profile) | "the server" |
| Car Thing bridge | the `bridge-thing` extension, which connects out to the bootleg-bridge-thing app or a bootleg-pod handheld | bridge, bridgething |
| Record | the core feature with id `capture` | capture, Record plugin |
| theme | a color scheme in theme format 1: 22 color roles, nothing else | color scheme, colorscheme |
| skin | a file in skin format 1: a theme plus choices from fixed lists (font family, corners, wordmark treatment, effects, cover placeholder) | |
| look | what a window is wearing: a theme or a skin | |
| device profile | a data file per kind of player (device profile format 1, vendored in `vendor/bootleg-devices/`): how to recognize it, support level, tier, features, sourced notes | |
| device tab | the details page for one paired device on the Devices page: what it reports, its profile, storage, remote | device page |

## Active Safety Constraints (Project-Specific Registry)
> **Governance Rule:** Every feature, background job, script, and refactor in this repository MUST honor all constraints listed below and in the global registry. Entries are append-only: loosening or removing one needs an owner directive and a dated `docs/adr/` entry.

* `[SAFE-BOOTLEG-001]` **Only files bootleg wrote are replaced or deleted on a medium.** Enforced by the manifest test in `vendor/bootleg-sync/src/apply.rs` (`dev.manifest.contains(path)`), covered by `vendor/bootleg-sync/tests/sync.rs` and by the `mine.txt` check at the end of `scripts/selftest.sh`. *Amendment, owner, 2026-11-28 (`docs/adr/2026-11-28-appledouble-companions.md`): the macOS AppleDouble companion `._<name>` of bootleg's own file, or of a folder below the managed folder, is removed too, only when it carries the AppleDouble magic number (`vendor/bootleg-sync/src/appledouble.rs`).*
* `[SAFE-BOOTLEG-002]` **Nothing is written to a volume before the user pairs it.** Enforced by `Device::is_paired` checks in `src-tauri/src/devices.rs`.
* `[SAFE-BOOTLEG-003]` **Every copy to a medium is read back from the medium, past the OS cache.** Enforced by `read_back_hash` in `vendor/bootleg-sync/src/apply.rs`.
* `[SAFE-BOOTLEG-004]` **Secrets rest only in the OS credential store; tests never touch the real one.** Store: `src-tauri/plugin-api/src/secrets.rs`; `BOOTLEG_SECRETS=memory` and `BOOTLEG_SELFTEST` select an in-memory store there; `tests/secrets.test.mjs`. Stated exception in `docs/SECRETS.md`: with no store (browser build, Linux without a keyring) secrets fall back to app storage and the UI says so. *Amendment, owner, 2026-11-30 (`docs/adr/2026-11-30-server-connections-on-devices.md`): a connection chosen for a device also rests on that device's storage, sealed to its player's key; see SAFE-BOOTLEG-016.*
* `[SAFE-BOOTLEG-005]` **Extensions and plugins are off until the user turns them on.** `enabled(id)` in `src/lib/extensions.js`. *Amendment, owner, 2026-12-17 (tightens nothing, widens the rule's reach): the parts of the app that were plugins and are now core features (CD, Record, Equalizer: `src/features/`) are held to the same rule: off until the user turns them on, in Settings → Features or in the first-run setup (`src/lib/features-ui.js`). A feature that is off is not loaded.*
* `[SAFE-BOOTLEG-006]` **Writing tag edits into files is off by default, reviewed per edit, and replaces a file in one rename.** Stated in `README.md` ("Editing tags") and the header of `src/lib/tag-files.js`; `tests/tag-files.test.mjs`. The enforcing function was not traced in this audit.
* `[SAFE-BOOTLEG-007]` **The LAN media server serves only files the user already opened, each under a random token address.** `share` and `token` in `src-tauri/src/lan.rs`. It binds every interface; see Contract gaps.
* `[SAFE-BOOTLEG-008]` **The media proxy binds loopback only.** The `Server::http` call in `src-tauri/src/proxy.rs` (line 43) names the loopback address.
* `[SAFE-BOOTLEG-009]` **A release has one version in every manifest and a changelog entry.** `scripts/check-version.mjs`, run first by `npm test`.
* `[SAFE-BOOTLEG-010]` **`vendor/` is read-only.** Documented only, not enforced in code (`README.md` "Vendored", `vendor/bootleg-vizualizer/VENDORING.md`), and currently broken; see Contract gaps. Enforced for `vendor/bootleg-ui/` alone since 2026-11-28: `tests/themes.test.mjs` compares every file with the hash in `SOURCE.json`.
* `[SAFE-BOOTLEG-011]` **An experimental plugin is never shown as supported; "supported" needs a hardware log row.** Documented only, not enforced in code (`docs/PLUGIN-SPEC.md` §7).
* `[SAFE-BOOTLEG-012]` **A theme that fails the format check is never applied, in whole or in part.** `applyTheme` in `src/lib/themes.js` (it calls `checkTheme` first); `tests/themes.test.mjs` ("refused whole") and `tests/themes.browser.test.mjs` (the stored-theme case) fail without it. Reason: theme values are written into the page's styles, and themes will come from other people.
* `[SAFE-BOOTLEG-015]` **Wi-Fi sync is offered only for paired devices on the link; bootleg sends a selection and file contents, and the device itself plans and applies (bootleg-pod SAFE-POD-013).** Owner go, 2026-11-28. Enforcement: `Session::open` in `src-tauri/src/link_sync.rs` takes only a session in `Links::ids`, which `link_open` in `src-tauri/src/link.rs` fills after `bootleg_link::check_player` and a paired answer (SAFE-BOOTLEG-014); `device_*` commands in `src-tauri/src/devices.rs` send `link:` volumes there and nowhere else; `device_pair` sends them as `sync.pair` (`link_sync::pair`), which the device carries out only after the person holding it says yes (bootleg-pod `sync_link::tests::storage_is_set_up_only_after_a_yes_on_the_device`); `device_unpair` refuses them. The plan, file and apply rules are the device's, tested by bootleg-pod `sync_link::tests::wifi_sync_plans_and_applies_on_the_player`. Not yet covered by a desktop-side test (the commands need a running app handle). *Addition, 2026-12-01 (link protocol revision 1.1, draft):* `device_owner` sends `link:` volumes as `sync.owner` (`link_sync::owner`), which the device carries out only after the person holding it says yes (bootleg-pod `sync_link::tests::storage_moves_here_only_after_a_yes_on_the_device`); storage in this computer is changed only from the Devices page's own question. Nothing here is loosened.
* `[SAFE-BOOTLEG-013]` **A skin never puts its own text on the page: every choice is looked up in the reader's lists, the one free-form value is checked path data, and a skin that fails the check is refused whole.** `applySkin`, `skinChoices`, and `PATH_RULE` in `src/lib/skins.js`; `tests/skins.test.mjs` ("refused whole", "unknown choices put nothing on the page") and the stored-skin case in `tests/themes.browser.test.mjs` fail without it. A skin format with a field for CSS, script, markup, fonts, or images would break this rule.
* `[SAFE-BOOTLEG-014]` **bootleg talks to a bootleg-pod player only over the link (encrypted, mutually authenticated), only after the user paired it with a code confirmed on the player, and refuses a paired player whose key changed.** Owner go, 2026-11-28 (bootleg-pod SAFE-POD-011). Enforcement: `link_open` / `link_pair` in `src-tauri/src/link.rs` (`bootleg_link::check_player`; `Peers::add` only after the player answered `paired`); tests in `vendor/bootleg-link/src/tests.rs`. The computer's key rests in the OS credential store (`link/identity`).
* `[SAFE-BOOTLEG-016]` **A server connection's secrets leave this computer only for a device chosen for it, only the fields its source plugin declares, and only sealed to a player there that reported a network and a key; they are read from the keychain for that send and kept nowhere else.** Owner, 2026-11-30 (`docs/adr/2026-11-30-server-connections-on-devices.md`). Enforcement: `serversFor` in `src/lib/devices.js` (chosen connections, declared fields only; `tests/devices.test.mjs` "only the plugin's declared secret fields leave the keychain"); `device_sources` / `to_source` in `src-tauri/src/devices.rs` (secret fields never in `sources.toml`; test `chosen_servers_go_to_the_device_with_their_secrets_sealed`, which leaves the token in the config on purpose); sealing and the player filter in vendored `bootleg_sync::sources::write` (its tests); over Wi-Fi only inside the link session (SAFE-BOOTLEG-014/015), sealed on the player (bootleg-pod `sync_link::tests::server_connections_arrive_over_the_link_sealed_to_this_player`).
* `[SAFE-BOOTLEG-017]` **Importing from an iPod never writes to the iPod. On macOS, bootleg refuses other apps' unmount and eject of that iPod only while an import job is running.** Owner, 2026-12-03: the agreed import plan; the "protect iPods from Finder" setting is off by default.
  * *Enforcement, branch `ipod-import`:*
    * The copier opens every file on the iPod read-only (`copy_verified` in `plugins/ipod/native/src/copy.rs`; `device::open` reads only).
    * `imports_from_a_read_only_ipod_and_changes_nothing_on_it` in `plugins/ipod/native/tests/import.rs` imports from a read-only folder and compares every file, byte for byte and time for time. Planting write access fails it (checked 2026-12-03).
    * The eject refusal is `guard::platform().hold` in the import job (`plugins/ipod/native/src/plugin.rs`). The `Hold` value is released by drop: `guard::tests::a_hold_ends_when_dropped_even_after_a_panic` (sim backend). Only a volume's own mount point is held: `a_folder_on_this_macs_own_disk_is_not_held`. The real DiskArbitration refusal is tested by the opt-in `macos_guard_refuses_eject_while_held`, on a throwaway disk image. Planting "approve everything" fails it (checked 2026-12-03).
* `[SAFE-BOOTLEG-018]` **Reading a Rio Karma never writes to it: bootleg sends only the commands that read, and takes only the read lock.** Owner, 2026-12-14: chose the Karma's Ethernet dock, offered as a read-only network (PEARL) source (`docs/PLAN.md`, "Shares and players on the network"; `docs/plugins/SHARES.md`).
* `[SAFE-BOOTLEG-019]` **Casting to a bootleg-pod sends a file only over the link to a player already paired with a code confirmed on it, and never makes a LAN address for it.** Owner direction 2026-12-18, go 2026-12-19 ("run on auto"); bootleg-pod SAFE-POD-017, `docs/adr/2026-12-19-cast.md` there. Enforcement: `src-tauri/src/link_cast.rs` (`open_session` refuses an unpaired id; only the seven audio extensions, 1 byte to 1 GB; SHA-256 sent for the player to check) and `resolveUrl` in `src/app.js` (no `lan_share` for the pod output). Not yet covered by an automated test (needs a player); checked by the pod-side sender test only.
* `[SAFE-BOOTLEG-020]` **Receiving casts is off until the user turns it on; it serves this network only, accepts a new sender only while the pairing window is open (15 min, one pairing) and after its pairing code is confirmed in the window (guest by hours of this computer's own clock, or permanent), and never fetches an address a sender names.** Owner direction 2026-12-20 (casting pod to desktop, with a pairing code). Enforcement: `src-tauri/src/link_target.rs` (`cast_target_start` is called only when `settings.castTarget`; `local_peer` before the handshake; `Gate` and one question at a time; ids, types (7 audio extensions), size (1 byte to 1 GB), SHA-256 and whole-file-only checks); tests `link_target::tests::a_sender_pairs_casts_a_checked_track_and_controls_playback`, `pairing_needs_the_window_and_a_guests_files_go_with_the_guest`. Threat model: bootleg-pod `docs/adr/2026-12-19-cast.md` (agent-written, awaiting the owner).
  * *Enforcement, branch `legacy-sources`:*
    * `Pearl::send` in `plugins/karma/native/src/pearl.rs` refuses any command outside `READ_ONLY` before a byte goes out; `lock_for_reading` is the only lock request, with lock type `LOCK_READ`.
    * `pearl::tests::commands_that_could_change_the_karma_never_leave` checks both: every changing command is refused with nothing sent, and the lock request on the wire is the read lock. Adding `WRITE_FILE_CHUNK` to `READ_ONLY`, or asking for `LOCK_WRITE`, fails it (checked 2026-12-14).
    * `nothing_that_could_change_the_karma_is_ever_sent` in `plugins/karma/native/tests/karma.rs` signs in, reads the details and a file from the simulated Karma (`src/sim.rs`), and requires its counts of changing commands and write locks to be zero.
    * Not yet checked on a real Karma (`docs/plugins/SHARES.md`, Hardware log).

## Contract gaps
Most serious first. All found 2026-11-28 by reading; nothing was run.
1. **Publishing playbook, Boundary pass; §6 Machine Facts Stay Out of Tracked Files** — a private LAN address at `docs/PLAN.md:134` and a link to the private home remote at `docs/STEM-FORMAT.md:4`, both in a public repository and its public history — found 2026-11-28.
2. **§8 Vendored Code Is Read-Only; vendoring playbook, Read-only, pinned to a tag** — `vendor/bootleg-vizualizer/` was edited in place in `849c0ba` (version raised to 0.10.0, packs added, `core/pack-runtime.js` changed); upstream is at 0.9.4 and has no tags, so the copy matches no published version and no check proves equality — found 2026-11-28.
3. **§1 Home Remote First / Commit, Push, and Publish Are Separate Approvals** — `origin` has two push addresses, so no push can reach the home remote alone and every push publishes; no private checkpoint is possible — found 2026-11-28.
4. **§6 Local Listeners Authenticate; Threat Model Before Design** — *Bridge half being closed on branch `link` (2026-11-28): handhelds are reached over the link (threat model: bootleg-pod `contracts/link_protocol.md` §7), not by a `ws://` address with a key; the Car Thing app address on loopback is unchanged. The LAN media server half stays open.* Original finding: `src-tauri/src/lan.rs:67` binds all interfaces with only an unguessable address as protection; the `bridge-thing` extension sends its key in a plain `ws://` address (`extensions/bridge-thing/extension.json:13`); no threat model document exists for either, and neither is in the user documentation as a security trade-off — found 2026-11-28.
5. **§6 Security Trade-Offs Are Documented** — the webview content security policy is switched off (`src-tauri/tauri.conf.json:11`) without a documented reason — found 2026-11-28.
6. **§1 Flaky Means Broken; §1a Never weaken a check with a retry** — `scripts/selftest.sh:31-32` relaunches the app once when autoplay is refused, with the cause described as "sometimes"; `.github/workflows/build.yml:79` lets the Windows self-test fail without failing the build, and no known-failures list names it (§7) — found 2026-11-28.
7. **§8 A Release Is a Tag; §1 Atomic Commits** — `v0.5.0` and `v0.6.0` are lightweight tags, not annotated; the 0.6.0 commit `7438186` holds the feature and the release together (14 files); 20 commits and about 30 changelog lines sit unreleased on `main` — found 2026-11-28.
8. **§8 Component Version Table; One Version, Everywhere** — the table is a draft in `docs/UPDATES.md` (which uses `v0.7.0` as its example); nothing checks plugin versions, their `native/Cargo.toml`, or the two spec constants against each other; extensions have no changelog; no `plugin/…` or `ext/…` tag exists — found 2026-11-28.
9. **§3 One Canonical Spec** — `vendor/bootleg-sync/README.md:3` links to `../../contracts/device_format.md`, which does not exist in this repository; the vendored trees do not state their source commit in a file; `README.md:78` tells readers to pull the visualizer by `<tag>` although upstream has none — found 2026-11-28.
10. **§7 Tests Are Discovered, Not Listed by Hand; everything CI runs is reachable locally** — `package.json:13` lists 25 test files by hand; the five native `cargo test` commands exist only in the CI file; the visualizer conformance tests `VENDORING.md` requires of each consumer are not run — found 2026-11-28.
11. **§7 Pinned Inputs** — CI uses `ubuntu-latest`, `macos-latest`, `windows-latest`, the `stable` Rust toolchain, and actions by major tag; there is no toolchain file; `ffmpeg` is installed unpinned — found 2026-11-28. *Update, 2026-12-04: the macOS desktop job is pinned to `macos-26` and the Linux desktop job to `ubuntu-22.04`; the rest is unchanged.*
12. **§3 File Size Guardrail; §7 Size Limits Measure More Than Lines** — worst three: `src/app.js` (894 lines, 109 kB, lines up to 789 characters), `tests/app.test.mjs` (534 lines, 99 kB), `src-tauri/src/offline.rs` (408 lines). Line counts understate size throughout because statements are packed; no formatter runs — found 2026-11-28.
13. **§7 Quick Command Matrix / Environment Check** — no lint, no typecheck, no single gate command, no environment check — found 2026-11-28.
14. **§5 Base Language** — British spelling in 29 tracked files outside `vendor/` (for example `README.md:16`, `CHANGELOG.md:13`, `docs/SOURCE-PLUGINS.md:20`); left as is. No spelling checker in the check command — found 2026-11-28.
15. **§6 License Compatibility (third-party notices file); Binaries Carry Provenance** — no notices file for the Rust and npm dependencies shipped in the desktop bundles — found 2026-11-28.
16. **§10 Handoff File / Decision Log / Design Docs Carry a Status** — no handoff file before this one; decisions live inside `docs/PLAN.md`, which has no status line and mixes shipped history with plans ("Status (v0.1)" at line 47); `docs/UPDATES.md` and `docs/PLUGIN-SPEC.md` do carry a status — found 2026-11-28.
17. **§6 Secrets at Runtime** — the optional live Jellyfin test takes a password from an environment variable (`plugins/jellyfin/jellyfin.test.mjs:62`) — found 2026-11-28.
18. **§7 Documents May Not Cite What Does Not Exist** — CI has not been seen running on the home remote (review of 2026-11-28); the workflow file's claim that Gitea can run it is Unverified — found 2026-11-28.
19. **§7 One Build Entry Point** — no `build.sh` at the root; `macos-universal`, `linux-arm64` and `windows-arm64` cannot be built by any script, and `linux-x64` and `windows-x64` only on their own systems or in CI — found 2026-12-04.
20. **§7 Target Tiers / Build Targets Table** — no reference-device run is recorded for any target except the macOS self-test in the release manifest — found 2026-12-04.
21. **§3 One Canonical Spec** — `docs/RELEASING.md` ("Manifest format") holds its own copy of the release manifest format, which is now canonical in the agents.md repository (`docs/release-manifest.md`) — found 2026-12-04.
22. **§3 One Canonical Spec; §8 Formats Are Contracts** — the `bootleg-notes` v1 format (notes, ratings, provenance, defects, tag edits, and since 2026-12-03 `plays`) has no written specification: its only description is the header comment of `src/lib/notes.js` and the code. Exported files carry it off the machine — found 2026-12-03.

## Proposed for the global contract
None.

## On hold
* ~~**The per-device tab and device profiles**~~ — owner, 2026-11-28: needed, but "being worked on in another session so wait on that". *No longer on hold (2026-11-30): that work landed on `main` on 2026-11-28 (`2b9e580` "a page for each device" through `ccc4338`), and the branch cleanup of 2026-11-30 found no device work left unmerged. New device work starts from `main`.*
* **A skin for proposed partner content (DankPods)** — owner's note, 2026-11-28. Not started: it uses a real person's brand, which needs recorded permission first (contract §6 Likeness and Permission). See `docs/THEMES.md`.

## Handoff
**Play history and love, 2026-12-04 to 05:** all of `docs/PLAN.md` "Roadmap: play counts" (steps 1 to 6), the other metrics, and "Love" are built on `main` (`docs/PLAY-HISTORY.md`); the handheld side is on bootleg-pod `master`. Verified: `npm test`, `npm run perf` and, at the commit in `release/release-manifest.json`, the macOS desktop build and self-test; the new screens looked at in headless Chrome. Unverified: real devices, real servers (Subsonic, Jellyfin, Plex counts and reporting), real Last.fm and ListenBrainz loves, the desktop app by hand. With the display asleep this Mac's audio clock stops in headless Chrome and the playback tests time out: run them with the display on (`caffeinate -d`). Open: resume position and hand-over (roadmap); loving albums and artists on servers; applying ReplayGain; the Pico firmware against the play rule. Not pushed as of this note; `origin/ipod-import` still to be deleted after the push.

**iPod import, 2026-12-03, branch `ipod-import`** (the plan, decisions and test results are in `docs/PLAN.md`, "Roadmap: iPod plugin" and "Roadmap: play counts", and `docs/plugins/IPOD.md`).
* **Built:**
  * The plugin `plugins/ipod`: a native iTunesDB reader, planner and verified copier, and the iPod page.
  * `src/lib/plugin-library.js`: the plugin library interface moved out of `src/app.js`, with `rating` and `plays` added.
  * `plays` in `src/lib/notes.js`.
  * `api.devices.volumes`.
  * The self-test scenario `selfTestIpod`.
* **Verified:**
  * Rust tests: 20 pass and 1 is ignored on purpose. The ignored one is the opt-in real-database test, which passed against a copy of the owner's iPod.
  * Two planted faults were caught: write access to the iPod, and a path escape.
  * `npm test`: everything passes, with no skips.
  * `cargo check` of `src-tauri` with the plugin: clean.
  * The reader on a copy of a real database. Tier: copy of a real device, not the device.
* **Unverified:**
  * Import through the app, and from the live iPod.
  * Linux and Windows.
  * The "Play Counts" file layout, which was written from memory.
* **Built after the first report:** the macOS eject refusal during an import. The desktop debug build and `scripts/selftest.sh` passed (the iPod scenario too).
* **Not built yet (agreed):** the "Protect iPods from Finder" setting, off by default.

**Code review, 2026-12-03:** fixes are listed in `CHANGELOG.md` and the plugins' changelogs; the report (verification tiers, unverified work, open findings) is in the bootleg-pod repository, `docs/reviews/`. The vendored `bootleg-sync` and `bootleg-link` carry the review's fixes. Unverified: the desktop app on Linux and Windows; device, drive, server and share behavior of the fixes.

As of commit `a022fdb` (2026-11-28); read from a worktree of that commit, and nothing was built or run for this layer.

**Layout:** `src/` web app (`app.js`, `lib/`, `lib/sources/`, `lib/outputs/`) · `src-tauri/` desktop shell and `plugin-api/` crate · `plugins/<id>/` (JS, tests, optional `native/` crate) · `extensions/<id>/` · `vendor/` (two subtrees) · `scripts/` (build, serve, self-test, version check, Linux container test) · `tests/` (unit, browser end-to-end, mock servers, perf) · `docs/`.

**Toolchain pins that exist:** Node 22 (CI only); `package-lock.json`; `src-tauri/Cargo.lock`; Rust edition 2021. Not pinned: Rust toolchain version, `@tauri-apps/cli` and `playwright-core` (caret ranges), runner images.

**Open items (from `docs/PLAN.md` and `CHANGELOG.md`):** release the `[Unreleased]` work; device sync still lacks transcoding, MTP, and Wi-Fi transports; plugin spec 2.0 is partly implemented (the "Not implemented yet" list at the top of `docs/PLUGIN-SPEC.md`); `docs/UPDATES.md` is unbuilt; performance leftovers listed under "Not done yet" in `docs/PLAN.md`; mobile profile is planned only.

**Needs owner:**
* Remove or keep the two private values in public docs, and whether public history is rewritten (gap 1).
* Split `origin` into a home remote and a separate public remote (gap 3).
* Move the 0.10.0 visualizer work upstream, tag upstream, and re-vendor (gap 2).
* Go or no-go, with a threat model, for the LAN media server and the bridge key (gap 4).
* Whether this file's gap list should be public as written, since merging it to `main` publishes it.
* The "not yet asked" kickoff rows, first: localization intent, the weakest supported device, the installed copy on the owner's machine.

**Themes (2026-11-28, branch `themes`, on top of the `performances` checkpoint `0d121df`):** built on the desktop and web app, skins included (skin format 1, the Scanline skin); see `docs/THEMES.md`. Still open: the skin template and web tool, loading a theme or skin from a file, themes and skins on bootleg-pod and the Car Thing app, device tabs and device profiles. `src/app.js` grew by five lines of wiring and is still over the size limit (gap 12). Found while verifying, not fixed: the desktop self-test is intermittent on this Mac with or without the theme work (the Plex music-video step times out; some runs stop early with most results missing), and its required-results check treats any non-empty value as a pass, so a `startup` value of `'error: …'` or `'timeout'` would count as passed (`scripts/selftest.sh:40`).

**Unverified work (tier):**
* Themes and skins on Linux and Windows desktop builds — not built or run (the macOS desktop build was). `color-mix()` needs a current system webview; an old WebKitGTK would show tints wrong.
* Themes with a real library, and the CD, Record, Library check and Scrobbling plugin pages in a light theme — the browser tests use generated fixtures; the plugin pages were not looked at in a light theme.
* CD plugin on real drives — simulator only (`CHANGELOG.md` says "experimental until it has been checked on real drives").
* Windows desktop self-test — runs in CI but may fail without blocking.
* macOS playback checks in CI — skipped on runners (`SELFTEST_ALLOW_NO_AUTOPLAY`); a run that skipped them is not a pass.
* Jellyfin, Plex, Scrobbling, Record, Library check plugins — mock servers and simulators; marked experimental.
* Linux x86_64 real audio output — `docs/PLAN.md` says not yet tried; that line dates from v0.1 and may be stale.
* Everything in this layer — by reading only.

**Known failures:** none recorded in the repository. An intermittent browser-test failure is described as fixed in `CHANGELOG.md` (`[Unreleased]`, Fixed).

**Out-of-repository state:** none recorded.

**Stale documents relied on:** `docs/PLAN.md` (status sections frozen at old versions; "v0.7" headings for unreleased work), `docs/UPDATES.md` (example versions ahead of reality).

## Decision log
Decisions found in `docs/PLAN.md` are recorded there with their dates and are not copied here.
| Date | Decision | Reason | Status |
|---|---|---|---|
| 2026-11-28 | Home remote first; this repository is public | owner statement, context profile | decided |
| 2026-11-28 | Commit subjects plain or `scope: sentence`, body states cause and verification | owner statement | decided |
| 2026-11-28 | US English for new text; existing spelling listed, not converted; shipped keys never change | owner statement | decided |
| 2026-11-28 | Home remote address left out of this public file | publishing playbook, boundary pass | agent-decided, unreviewed |
| 2026-11-28 | User-facing text calls the player and its storage a **device**, not a "card": many players have only internal storage ("referring the device as a device is probably best, since many will not have a card"). Code identifiers and file formats keep their names. | owner statement | decided |
| 2026-12-04 | "Star" becomes **Love** with a heart; star ratings stay stars (`docs/PLAN.md`, "Love") | owner statement | decided |
| 2026-12-04 | Full play history on the desktop; every missing metric wanted; resume position on the roadmap (`docs/PLAN.md`) | owner statement: "the more data the better on desktop" | decided |
| 2026-11-28 | Theme decisions (home of the format, bootleg's own themes, no new dependency) | recorded in `docs/THEMES.md`, Decisions | see there |

## Lessons
* A browser playback test that times out may mean the Mac's display is asleep: `AudioContext.currentTime` stops advancing, even on an empty page (2026-12-05).
* A trailing `//` comment on a long packed line swallows whatever follows on it: an `else` branch was lost that way (2026-12-05, caught by `tests/library.test.mjs`).
* A cancelled CI job with no steps is GitHub refusing the runner, not a test result: read the job's annotations (`gh api repos/<owner>/<repo>/check-runs/<job id>/annotations`). Seen twice: `macos-latest` arm64 not acquired for capacity (2026-11-30), and `macos-14` already retired when it was pinned ("configuration … not supported" on every run from 2026-11-30 to 2026-12-04, so no macOS build ran in that time). GitHub keeps only two macOS images, so a pinned label must be moved before its image retires.
* Update `vendor/bootleg-vizualizer/` only by `git subtree pull` (upstream's `bin/sync-consumers.mjs --apply` does it): 0.10.0 went in as a plain copy, so the 0.10.1 pull conflicted on every file both sides had changed (resolved to upstream, 2026-11-28).
* Read every copy back from the medium, past the OS cache: a test card silently lost a 128 KiB block (`docs/PLAN.md`, Transports).
* Run the web build before `tauri build`: a stale `dist/` was once packaged (`docs/PLAN.md`, v0.2).
* WebKitGTK cannot stream from `asset://`; fall back to a blob address (`docs/PLAN.md`, Desktop platforms).
* A keychain item on macOS is tied to the binary that made it, so each unsigned debug build prompts again (`docs/SECRETS.md`).
* A check for changes during a running sync must queue, not drop: it was the intermittent CI failure (`CHANGELOG.md`).
* macOS Keychain access survives an update only for builds signed with an Apple-issued team certificate: for anything else the item's access list holds `cdhash:<hash>`, so a self-signed certificate does not help (tested 2026-11-28; `docs/SECRETS.md`, "The macOS prompt"). Keep all secrets in one item so an update costs one prompt.

## Communication log
* **[COMM-BOOTLEG-001] An inference about a device's health reported as its state** · agent-assumption · 2026-12-03 · resolved
  * **Said:** while copying the owner's iPod, the agent wrote "The iPod is getting worse … That fits your backlight observation, or failing memory."
  * **Understood:** that the iPod was failing.
  * **Meant:** the log showed USB resets during long runs of music reads. The cause was unknown: the iPod's memory, power under load, the cable or adapter, or macOS's FAT driver. The owner: "finder and apple music are treating the ipod as normal and stable this whole time."
  * **Cost:** near-miss. It could have pushed the design toward a "dying device" assumption.
  * **Rule:** report what the log shows and list the possible causes, and label an inference about hardware as one (contract §2 Label Interpretations; §1 Written From Memory Is Unverified). The diagnosis is a test: re-read a file that copied cleanly before, then the one that hung.
  * **Repeated the same day:** the iPod left USB in the middle of a test, and the agent took it for another fault and built a theory on it ("a hung write"). The owner had unplugged it: "the unplug is me". Promoted rule: when a device disappears during hands-on work, first ask whether the person unplugged it, then interpret the log. A drop that never reconnects is the usual sign of an unplug.
