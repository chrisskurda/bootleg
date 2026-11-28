# bootleg-link

The bootleg link protocol, version 1: discovery over mDNS, Noise XX encryption, and pairing codes confirmed on the player. The spec is `contracts/link_protocol.md` in bootleg-pod, which is canonical. Both sides live in this crate: `accept` for the player, `connect` and `check_player` for the computer.

Lives in bootleg-pod at `crates/bootleg-link`. The desktop bootleg app vendors this folder at `vendor/bootleg-link` with `git subtree`. Change it here, then pull it there; never edit the vendored copy. It runs on the floor handhelds and the ARMv6 build, so it stays pure Rust: snow is used without its `std` feature, which would bring in ring.

    cargo test -p bootleg-link
    cargo run -p bootleg-link --bin bootleg-link -- browse | connect <host:port>
