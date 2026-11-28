# Themes, skins, and device profiles

Status: **themes and skins built, unreleased** (2026-11-28). The skin template, the web skinning tool, other platforms, and device profiles: **draft**, nothing built (2026-11-28).

This document says how the desktop and web app uses themes, and records the plan for what follows. The rules of the two formats are not restated here: they live in `vendor/bootleg-ui/theme_format.md` and `vendor/bootleg-ui/skin_format.md`.

## Themes (built)
A theme is a color scheme: one JSON file naming a color for each of 22 roles. bootleg ships six of its own: bootleg Dark (the look since 0.1.0, still the default), bootleg Light, Midnight, Ember, Moss, and Paper. **Settings → Appearance** chooses one, or "Match the system", which uses bootleg Dark or bootleg Light with the operating system's setting and changes with it.

### Where things live
| What | Where |
|---|---|
| The format, its validation cases, the standard themes, the legibility rules | `vendor/bootleg-ui/`: a copy of `contracts/ui/` in the bootleg-pod repository, which is their one home. `SOURCE.json` there names the commit and a hash per file. |
| Refreshing that copy | `node scripts/vendor-ui.mjs <path to a bootleg-pod checkout>`. Never edit the copy; `tests/themes.test.mjs` fails if a file no longer matches its hash. |
| The theme reader (check, apply, choose) | `src/lib/themes.js` |
| The skin reader, and applying a stored look in the mini player | `src/lib/skins.js` |
| The styles a skin switches on | `src/skin.css`, loaded by both windows |
| The Settings row and the desktop self-test step | `src/lib/themes-ui.js` |
| What the build writes | `dist/themes.json` (the standard themes and skins, checked at build time) and `dist/theme.css` (the default theme as a stylesheet, so pages have colors before any script runs). Both are generated; neither is edited. |

### How the pages use a theme
* `index.html` and `mini.html` load `theme.css`, then their own styles, which use the roles as CSS variables (`accent_hover` is `--accent-hover`). `style.css` defines no role itself.
* Tints (a soft error background, a callout border) are derived in `style.css` with `color-mix()` from a role and a surface, so they follow every theme.
* The main window applies the chosen look (a theme or a skin) and leaves it in its settings store; the mini player window reads it from there and follows changes while open.
* A theme that fails the format check is refused whole and the current theme stays. This holds for the stored copy too.
* Plugins and extensions style themselves with the same variables.

## Skins (built)
A skin is a theme plus choices from fixed lists. **Settings → Appearance** lists skins under the themes; the setting is `skin:<id>`. One skin ships: **Scanline**, one color with scanlines, monospaced type, square corners, and reversed selection.

| A skin's choice | How the app applies it |
|---|---|
| its theme | exactly as a theme |
| font family | `--sans` is set to one of four built-in font stacks |
| corners | `--r`, the number every corner radius in the stylesheets is multiplied by (0 for square) |
| wordmark treatment | `data-wordmark` on the page; `skin.css` has the rule for each treatment |
| effects | `data-effects`; `skin.css` has the rule for each effect |
| cover placeholder | the checked outline becomes a mask image; the glyph in the markup is hidden |

Nothing a skin wrote reaches the page as text: each value is looked up in the reader's own lists, and the outline is checked against a grammar that holds only path commands and numbers. A token the reader does not know means the default. A skin that fails the check is refused whole. Choosing a plain theme takes every part of a skin off.

A new corner radius in a stylesheet must be written `calc(Npx * var(--r, 1))`; `tests/skins.test.mjs` fails on a fixed one.

### What does not change with the theme or skin
* Media surfaces stay dark: the visualizer stage, the timeline and its spectrogram, video, and the separate visualizer screen (`screen.html`, not themed at all). Marks drawn over them (playhead, defect hatching, overlay buttons) are literal light colors.
* Shadows and scrims are black with transparency in every theme.
* The two DJ deck colors and the timeline legend swatches are fixed: they identify things rather than decorate.
* The wordmark: "boot" plain, "leg" bold in the theme's accent. A theme recolors it and cannot otherwise change it.

### Known limits
* A canvas (the equalizer curve, the Record plugin's waveform) is drawn in the theme of the moment it was painted and updates at its next repaint.
* With a theme other than the default, the first frame of a window can show the default before the stored theme is applied.
* The legibility rules cover text on plain surfaces. Text on derived tints was checked by eye in bootleg Light and Paper, not by a rule.
* Themes and skins from outside the standard set cannot be loaded yet: there is no import.
* A skin's effects are not drawn on the separate visualizer screen, and dialogs in the browser's top layer sit above the scanlines.
* Scanline's reversed selection was checked on the navigation, buttons, and track rows; the other selected rows use the same rule and were not each looked at.

## Decisions
| Date | Decision | Status |
|---|---|---|
| 2026-11-28 | The theme format and the standard themes live in bootleg-pod's `contracts/ui/` and are copied into each front end. | decided (owner agreed to the agent's recommendation) |
| 2026-11-28 | The standard themes are bootleg's own. Published design systems are inspiration only: "create our own themes, we can just use the standards for inspiration without using any of their content". | decided (owner) |
| 2026-11-28 | No new dependency for themes: palettes are fixed files, not generated from a seed color. | decided (owner agreed to the agent's recommendation) |
| 2026-11-28 | Themes are colors only; everything else is a skin. Colors are `#rrggbb` only. Tints are derived by the front end. Media surfaces stay dark. | agent-decided, unreviewed |
| 2026-11-28 | The six themes, their names, and their palettes. | agent-decided, unreviewed |
| 2026-11-28 | Skins: "includes color schemes, can add to UI within limits, update graphics/wordmarks as long as bootleg branding retained"; first one "monochrome scanline ... original ipod inspired". | decided (owner's notes) |
| 2026-11-28 | What "within limits" means in skin format 1: a skin contains its theme; four font families, three corner shapes, three wordmark treatments, three effects, one graphic slot given as path data; no CSS, script, font files, or images; unknown tokens fall back to defaults. | decided (agent's design; owner, 2026-11-28, after trying it: "skins too") |
| 2026-11-28 | The Scanline skin: its name, its gray-green palette, and its choices. It recalls early one-color displays in general and uses no other maker's marks, names, artwork, or typefaces. | decided (agent's design; owner, 2026-11-28: "scanline looks good i like it") |

## Plan (owner's notes of 2026-11-28; nothing below is built)
1. **More for skins to choose from.** Format 1 has one graphic slot and three effects. More slots (player-bar icons, the empty-library picture) and effects can be added without a new version.
2. **A versioned skin template and a web-based skinning tool**, built on the same formats and validation cases, with a way to load a theme or skin from a file.
3. **Every supported platform.** The mini player follows the desktop look. bootleg-pod reads both formats since 2026-11-28 with its own reader, which passes the same case files; it has its own Theme setting and draws part of a skin (its `docs/PLAN.md`, *Looks*). Still to do: sending the desktop's choice to a paired player, loading a look from the card, the rest of a skin on the player, and the Car Thing app, which still carries a hand-copied palette.
4. **A tab for each paired device, and device profiles.** A profile is a data file per kind of player: hardware facts, supported features, and notes for that platform (the owner's example: on the R36S, a headphone amplifier is recommended). The Devices page gets a tab per paired device showing its profile. bootleg-pod's plan already names profiles as plain data files; the format's home is to be settled with it.

**On hold (owner, 2026-11-28):** item 4, the device tab and device profiles. It is needed, and it is being worked on in another session; do not start it from here until the owner says so.

**On hold:** a skin for proposed partner content (DankPods). It uses a real person's brand, so it waits for permission recorded in writing, with who gave it, when, and how to withdraw it.
