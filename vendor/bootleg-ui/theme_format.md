# bootleg theme format 1

Status: **draft**, 2026-11-28. Implemented by the desktop bootleg app (`src/lib/themes.js` there) and by bootleg-pod (`crates/pod/src/theme.rs`). Not yet read by the Car Thing app.

A theme is a color scheme for a bootleg player: one small JSON file that names a color for each role the interface uses. The same file is meant to drive every bootleg front end (desktop and web, the mini player, bootleg-pod, the Car Thing app), each drawing with its own engine.

This directory is the canonical home of the format and of the standard themes. Other repositories carry a copy that names the commit it was taken from and is never edited there. Change the rules here first.

**Themes are colors only.** Fonts, shapes, graphics, wordmark treatment, and effects belong to *skins*, a separate format that contains a theme (`skin_format.md`). A theme cannot remove or restyle the bootleg wordmark.

**The standard themes are bootleg's own.** Their palettes were made for bootleg. Published design systems were used as inspiration for how roles are organized, and nothing was copied from them: no palettes, names, or files (owner decision, 2026-11-28).

## 1. File
One JSON object, UTF-8, in a file named `<id>.json`.

```json
{
  "format": "bootleg-theme",
  "version": 1,
  "id": "bootleg-dark",
  "name": "bootleg Dark",
  "scheme": "dark",
  "colors": { "bg": "#0d0f17", "ink": "#e7eaf6" }
}
```

| Field | Type | Rule |
|---|---|---|
| `format` | string | exactly `bootleg-theme` |
| `version` | integer | `1`. JSON does not tell `1` from `1.0`, so a whole number written with a fraction part is the same integer; `1.5` is not a version. See §4 for other values. |
| `id` | string | 1 to 40 characters from `a-z`, `0-9`, `-`; starts with a letter or digit. Stable: settings refer to a theme by id. |
| `name` | string | shown to the user. 1 to 40 long, counted in UTF-16 code units so that every reader draws the line at the same place (most characters are one unit; an emoji is usually two). |
| `scheme` | string | `dark` or `light`: whether the theme's surfaces are dark or light. Front ends use it for native controls and to pick a theme when following the system setting. |
| `colors` | object | every key in §2, each a color in the form of §3. |

## 2. Color roles
All 22 are required. Front ends map them to their own names (the desktop app uses CSS variables with `_` written as `-`, for example `--accent-hover`).

| Key | Role |
|---|---|
| `bg` | the window background |
| `well` | inset fields: inputs, meters, previews |
| `rail` | side rails and secondary bars |
| `panel` | raised surfaces: top bar, cards, menus |
| `panel2` | controls on a panel: buttons, hovered rows |
| `hover` | a hovered control |
| `line` | borders and dividers |
| `stage` | behind media: visualizer, timeline, video. Stays dark in light themes; text drawn over media is always light. |
| `ink` | main text |
| `muted` | secondary text |
| `faint` | hints, placeholders, disabled marks |
| `accent` | the brand accent: the bold half of the wordmark, links, the primary button, the current item |
| `accent_hover` | the primary button when hovered |
| `on_accent` | text and icons on `accent`, `accent_hover`, and `bad` fills |
| `accent2` | the second accent: notes, callouts, ranges |
| `sel` | the background of a selected or playing row, and an "on" toggle |
| `sel_line` | the border that goes with `sel` |
| `ok` | success, in sync, supported |
| `warn` | caution, experimental, solo |
| `bad` | errors, mute, destructive |
| `star` | rating stars |
| `info` | neutral kind labels |

Tints (a soft error background, a callout border) are not theme fields. Each front end derives them by mixing a role with a surface, so a theme stays short and the tints always match.

## 3. Colors
A color is a string of `#` and exactly six hexadecimal digits (`#rrggbb`), in either case. No alpha, no short form, no names, no functions. One form keeps every reader trivial, including the ones on small devices.

## 4. Versions and compatibility
* A reader **ignores** fields and color keys it does not know, and a tool that rewrites a theme preserves them. New optional fields and new color keys with a documented fallback do not change `version`.
* `version` changes only for an incompatible change. A reader that meets a `version` higher than it knows **refuses the theme** and says why; it never guesses.
* A theme that fails any rule in §1 to §3 is refused as a whole. A front end then keeps its current theme.

## 5. Validation results
A validator returns the first failing rule as a code, checked in this order. Implementations in every language return the same code for the cases in `theme_cases.json`, which is the single set of test vectors for this format.

| Code | Meaning |
|---|---|
| `not_object` | the document is not a JSON object |
| `format` | `format` is not `bootleg-theme` |
| `version` | `version` is not a positive integer |
| `version_newer` | `version` is higher than the reader knows |
| `id` | `id` breaks its rule |
| `name` | `name` breaks its rule |
| `scheme` | `scheme` is not `dark` or `light` |
| `colors` | `colors` is not an object |
| `color_missing` | a required key is absent (the result names the first, in the order of §2) |
| `color_invalid` | a required key is not a §3 color (the result names the first, in the order of §2) |

## 6. Legibility rules for standard themes
Every theme in `themes/` meets a set of minimum contrast ratios (WCAG 2 relative luminance) between text roles and the surfaces they sit on: 7 for `ink`, 4.5 for `muted` and for `accent` used as text, 3 for `faint` and `star`, and so on. The rules are data, the `legibility` list in `standard.json` (each entry: foreground roles `fg`, surface roles `on`, and the ratio `min`), and that list is the only place they are defined. Consumers check the standard themes against it in their test gate. Themes from elsewhere are not refused for missing it.

## 7. The standard set
`standard.json` lists the standard themes in menu order (`themes`), names the default (`default`) and the pair used when a front end follows the system's dark or light setting (`system`), and holds the legibility rules of §6. Every id in it has a file in `themes/`, and every file in `themes/` is listed.

`bootleg-dark` is the look bootleg has had since 0.1.0 and stays the default.

## 8. History
* **1** (2026-11-28, draft): first version.
