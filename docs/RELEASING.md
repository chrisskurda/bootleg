# Release builds

**Status:** built, 2026-11-28. Run on macOS arm64 only so far; the Linux x64 and Windows paths and `--publish` are written but not yet run (see [Not yet verified](#not-yet-verified)).

One command builds everything a release consists of and puts it in one folder:

```sh
npm run release:all
```

| What | Built by | On |
|---|---|---|
| Visualizer package (`.tar.gz` of the tagged tree) | bootleg-vizualizer `bin/release-build.sh` | any machine |
| Desktop app, macOS arm64 (`.app`, zipped) | `scripts/release-build.sh` | a Mac |
| Desktop app, Linux x64 (`.deb`, `.AppImage`) | `scripts/release-build.sh` | an amd64 Linux machine |
| Desktop app, Windows x64 (installer) | `scripts/release-build.ps1` | a Windows machine |
| bootleg-pod for Linux handhelds (PortMaster zip, 64-bit and 32-bit ARM) | bootleg-pod `scripts/release-build.sh` | a Mac with Docker |
| bootleg-pod for Android (APK, debug-signed) | bootleg-pod `scripts/release-build.sh` | a Mac with the Android SDK |

MusicGen, Composer and the video creator have their own release cycles and are not part of this.

The command expects the `bootleg-vizualizer` and `bootleg-pod` checkouts beside this one (`--vizualizer <dir>` and `--pod <dir>` when they are elsewhere). It builds only. It does not change versions, commit, tag, or push, unless you add `--publish`.

## What the command does

1. **Compares the visualizer in every consumer with the visualizer checkout** (bootleg, the video creator, Composer, the Car Thing app), by content, using bootleg-vizualizer's `bin/sync-consumers.mjs`. If a copy differs it asks whether to re-vendor now. *Yes* runs each consumer's own vendoring script; a `git subtree` consumer gets a commit, which is not pushed. *No* builds with the copies as they are and says so in the result. Without a terminal the answer is no.
2. **Runs each repository's release build**, in the order visualizer, desktop, pod. Each one runs its tests, builds, checks what it built, and writes `release/` with a `release-manifest.json`. One failing does not stop the others.
3. **Collects the files** into `release-all/`, checking each against the sha256 its build recorded, and writes one combined `release-manifest.json`.
4. **Prints a table** of every target. A target is `built here`, `imported`, `NOT BUILT` (with where to build it), or `FAILED`. Skipped tests and builds from a modified tree are named on the row. The exit status is non-zero when anything failed.

Options: `--only visualizer,desktop,pod` · `--skip-tests` (recorded as skipped, never as passed) · `--import <dir>` · `--out <dir>` · `--publish`.

On a Mac (outside CI) `scripts/release-build.sh` also installs the app it built: the previous `/Applications/bootleg.app` goes to the Trash and the new one takes its place (owner, 2026-11-28); `--no-install` skips that. *Not yet run* (added 2026-11-28).

A build from a tree with uncommitted changes carries `-dirty` in its file name and `"dirty": true` in the manifest.

## Building the other desktop targets

A Mac cannot build the Linux x64 or Windows apps. There are two ways to get them.

**Through CI (the release path).** Pushing a `v*` tag makes CI build, self-test and attach all three desktop apps to a release (`.github/workflows/build.yml`). `--publish` below does that push.

**On a machine of that kind.** Clone this repository there, check out the same commit, and run the build script. Then bring its `release/` folder back and add it to the collection:

```sh
npm run release:all -- --import /path/to/linux/release --import /path/to/windows/release
```

An imported build made from a different commit than the local one is marked on its row.

### Linux (amd64)

Needs Node 22 or newer, Rust (rustup, stable), Google Chrome, and these packages (Debian and Ubuntu names; the same list CI installs):

```sh
sudo apt-get install -y build-essential curl git pkg-config file ffmpeg xvfb dbus-x11 \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev libasound2-dev \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav
scripts/release-build.sh
```

Output: `release/bootleg-<version>-linux-x64.deb` and `.AppImage`. Build on the oldest distribution you want to support: the binary needs at least the glibc of the machine that built it (CI uses Ubuntu 22.04).

### Windows (x64)

Needs Node 22 or newer, Rust with the MSVC toolchain, the Visual Studio C++ build tools, WebView2 (part of Windows 11), ffmpeg, Google Chrome, PowerShell 7, and Git for Windows (its `bash` runs the self-test).

```powershell
pwsh scripts/release-build.ps1
```

Output: `release\bootleg-<version>-windows-x64-setup.exe`. The installer is not code-signed, so Windows warns when it is run.

## Publishing

```sh
npm run release:all -- --publish
```

Do the release steps in [CONTRIBUTING.md](../CONTRIBUTING.md) first (changelog section, the version in all three manifests, commit, push the branch). `--publish` then creates the annotated tag `v<version>` and pushes it. It refuses unless all of these hold:

- the run was complete: every target this machine can build was built here, with tests, from an unmodified tree, and the visualizer copies are in sync;
- the working tree is clean, the version check passes, and `CHANGELOG.md` has a section for the version;
- the tag does not exist yet, here or on the remote (a published version is never changed);
- the commit is already on `origin/main`;
- it is run from a terminal, and you type the tag name when asked.

It shows every address the tag will be pushed to before asking. Pushing the tag is a public release: CI attaches the builds to it.

## Known failures

- **Windows self-test.** Reported, not blocking, in CI and in `release-build.ps1`: the self-test is new on Windows. Its real result (`pass`, `fail`, or `not-run`) is in the manifest. Until it is blocking, a Windows build is not proven by it.

## Not yet verified

As of 2026-11-28:

- `scripts/release-build.sh` on Linux: not run. The macOS path of the same script was run end to end on macOS arm64 from a clean checkout of `a022fdb` (tests, native tests, build, self-test, package all passed).
- `scripts/release-build.ps1`: parsed by PowerShell on macOS, never run on Windows.
- `--import`: run with a folder built in a second checkout on the same Mac, and with a tampered file (rejected). Not run with a build from another machine.
- `--publish`: only its argument check was exercised. The other refusals and the tag push itself were not run.

## Manifest format

`release-manifest.json`, schema 1. Each build writes one; the collection writes a combined one.

```json
{
  "schema": 1, "component": "bootleg-desktop", "version": "0.6.0", "commit": "<full hash>",
  "dirty": false, "tagged": true, "host": "darwin-arm64", "builtAt": "2026-11-28T18:00:00Z",
  "result": "complete",
  "steps": [{ "name": "tests", "status": "pass", "note": "" }],
  "artifacts": [{ "file": "bootleg-0.6.0-macos-arm64.zip", "target": "macos-arm64", "bytes": 1, "sha256": "<hex>" }]
}
```

`result` is `complete` or `failed`. A step's `status` is `pass`, `fail`, `skipped`, or `not-run`. Readers ignore keys they do not know; the schema number changes only when an older reader would misread the file.
