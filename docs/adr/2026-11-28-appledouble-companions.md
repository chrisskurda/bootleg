# 2026-11-28: bootleg removes the macOS `._` companions of its own files

**Status:** decided (owner, 2026-11-28). **Amends:** SAFE-BOOTLEG-001.

The decision, its reasons and its limits are recorded where the device format lives: bootleg-pod `docs/adr/2026-11-28-appledouble-companions.md`. In short: a Mac writing to FAT or exFAT leaves a hidden `._<name>` beside every file and folder bootleg writes, and simple players (USB/SD speakers, car stereos) try to play them. bootleg-sync (vendored here in `vendor/bootleg-sync/src/appledouble.rs`) now removes such a companion only when it belongs to a file in the manifest or a folder below the managed folder, and only when it starts with the AppleDouble magic number. Everything else named `._…` is untouched.
