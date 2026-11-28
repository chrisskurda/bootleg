# Themes, skins, and device profiles

Status: **themes built, unreleased** (2026-11-28). Skins and device profiles: **draft**, nothing built (2026-11-28).

This document says how the desktop and web app uses themes, and records the plan for what follows. The rules of the theme format are not restated here: they live in `vendor/bootleg-ui/theme_format.md`.

## Themes (built)
A theme is a color scheme: one JSON file naming a color for each of 22 roles. bootleg ships six of its own: bootleg Dark (the look since 0.1.0, still the default), bootleg Light, Midnight, Ember, Moss, and Paper. **Settings → Appearance** chooses one, or "Match the system", which uses bootleg Dark or bootleg Light with the operating system's setting and changes with it.

### Where things live
| What | Where |
|---|---|
| The format, its validation cases, the standard themes, the legibility rules | `vendor/bootleg-ui/`: a copy of `contracts/ui/` in the bootleg-pod repository, which is their one home. `SOURCE.json` there names the commit and a hash per file. |
| Refreshing that copy | `node scripts/vendor-ui.mjs <path to a bootleg-pod checkout>`. Never edit the copy; `tests/themes.test.mjs` fails if a file no longer matches its hash. |
| The reader (check, apply, choose) | `src/lib/themes.js` |
| The Settings rows and the desktop self-test step | `src/lib/themes-ui.js` |
| What the build writes | `dist/themes.json` (the standard set, checked at build time) and `dist/theme.css` (the default theme as a stylesheet, so pages have colors before any script runs). Both are generated; neither is edited. |

### How the pages use a theme
* `index.html` and `mini.html` load `theme.css`, then their own styles, which use the roles as CSS variables (`accent_hover` is `--accent-hover`). `style.css` defines no role itself.
* Tints (a soft error background, a callout border) are derived in `style.css` with `color-mix()` from a role and a surface, so they follow every theme.
* The main window applies the chosen theme and leaves it in its settings store; the mini player window reads it from there and follows changes while open.
* A theme that fails the format check is refused whole and the current theme stays. This holds for the stored copy too.
* Plugins and extensions style themselves with the same variables.

### What does not change with the theme
* Media surfaces stay dark: the visualizer stage, the timeline and its spectrogram, video, and the separate visualizer screen (`screen.html`, not themed at all). Marks drawn over them (playhead, defect hatching, overlay buttons) are literal light colors.
* Shadows and scrims are black with transparency in every theme.
* The two DJ deck colors and the timeline legend swatches are fixed: they identify things rather than decorate.
* The wordmark: "boot" plain, "leg" bold in the theme's accent. A theme recolors it and cannot otherwise change it.

### Known limits
* A canvas (the equalizer curve, the Record plugin's waveform) is drawn in the theme of the moment it was painted and updates at its next repaint.
* With a theme other than the default, the first frame of a window can show the default before the stored theme is applied.
* The legibility rules cover text on plain surfaces. Text on derived tints was checked by eye in bootleg Light and Paper, not by a rule.
* Themes from outside the standard set cannot be loaded yet: there is no import.

## Decisions
| Date | Decision | Status |
|---|---|---|
| 2026-11-28 | The theme format and the standard themes live in bootleg-pod's `contracts/ui/` and are copied into each front end. | decided (owner agreed to the agent's recommendation) |
| 2026-11-28 | The standard themes are bootleg's own. Published design systems are inspiration only: "create our own themes, we can just use the standards for inspiration without using any of their content". | decided (owner) |
| 2026-11-28 | No new dependency for themes: palettes are fixed files, not generated from a seed color. | decided (owner agreed to the agent's recommendation) |
| 2026-11-28 | Themes are colors only; everything else is a skin. Colors are `#rrggbb` only. Tints are derived by the front end. Media surfaces stay dark. | agent-decided, unreviewed |
| 2026-11-28 | The six themes, their names, and their palettes. | agent-decided, unreviewed |

## Plan (owner's notes of 2026-11-28; nothing below is built)
1. **Skins.** A skin is a theme plus a fixed list of things it may change: fonts, corner radii, a wordmark treatment chosen from allowed variants, named graphic slots, and named effects. No free-form CSS or script, so a skin from anyone is safe to load and the bootleg branding stays ("update graphics/wordmarks as long as bootleg branding retained"). Its format will sit beside the theme format in `contracts/ui/`. First skin: monochrome with scanlines, inspired by early click-wheel players; it matches a look and uses no one else's marks, artwork, or names.
2. **A versioned skin template and a web-based skinning tool**, built on the same format and validation cases.
3. **Every supported platform.** The mini player follows the desktop theme today. bootleg-pod and the Car Thing app still carry hand-copied palettes; each needs a reader of the format that passes `theme_cases.json`, or constants generated from the theme files.
4. **A tab for each paired device, and device profiles.** A profile is a data file per kind of player: hardware facts, supported features, and notes for that platform (the owner's example: on the R36S, a headphone amplifier is recommended). The Devices page gets a tab per paired device showing its profile. bootleg-pod's plan already names profiles as plain data files; the format's home is to be settled with it.

**On hold:** a skin for proposed partner content (DankPods). It uses a real person's brand, so it waits for permission recorded in writing, with who gave it, when, and how to withdraw it.
