# bootleg skin format 1

Status: **draft**, 2026-11-28. Implemented by the desktop bootleg app (`src/lib/skins.js` there) and by bootleg-pod (`crates/pod/src/theme.rs`, which draws part of it: see its header). Not yet read by the Car Thing app.

A skin changes more of a bootleg player's look than a theme can. It is one JSON file that **contains a complete theme** (`theme_format.md`) and adds a short, fixed list of other choices: the font family, the shape of corners, how the wordmark is drawn, named effects, and a few named graphics.

**A skin chooses from what the format offers; it cannot bring its own code.** There is no field for CSS, script, markup, fonts files, or images. Every value is an item from a list in this document, or icon outline data in the small grammar of §6. That is what makes a skin from anyone safe to load, and what lets players that do not draw with a web engine (bootleg-pod) support the same file.

**The branding stays.** In every skin the wordmark is the word `bootleg`, lowercase, with `leg` set apart from `boot`. A skin picks one of the treatments in §4; it cannot replace, rename, or hide the wordmark.

This directory is the canonical home of the format and of the standard skins. Change the rules here first.

## 1. File
One JSON object, UTF-8, in a file named `<id>.json`.

```json
{
  "format": "bootleg-skin",
  "version": 1,
  "id": "scanline",
  "name": "Scanline",
  "theme": { "format": "bootleg-theme", "version": 1, "id": "scanline", "name": "Scanline", "scheme": "light", "colors": {} },
  "type": { "family": "mono" },
  "shape": { "corners": "square" },
  "wordmark": { "style": "mono" },
  "effects": ["scanlines", "inverse_selection"],
  "graphics": { "cover_placeholder": { "path": "M9 4v10z" } }
}
```

| Field | Required | Rule |
|---|---|---|
| `format` | yes | exactly `bootleg-skin` |
| `version` | yes | integer `1`, read as in the theme format (`1.0` is `1`). Other values: §7. |
| `id` | yes | same rule as a theme id. Stable: settings refer to a skin by id. |
| `name` | yes | shown to the user; same length rule as a theme name (1 to 40 UTF-16 code units). |
| `theme` | yes | a complete theme document that passes every rule of `theme_format.md`. Its `id` and `name` are not shown; by convention they repeat the skin's. |
| `type` | no | an object; §2 |
| `shape` | no | an object; §3 |
| `wordmark` | no | an object; §4 |
| `effects` | no | an array; §5 |
| `graphics` | no | an object; §6 |

**Tokens.** Every choice in §2 to §5 is a *token*: a string of 1 to 24 characters from `a-z`, `0-9`, `_`, starting with a letter. A value that is not a token makes the skin invalid. A token that is well formed but **not known to the reader is not an error**: the reader uses the default for that choice (or skips that effect). This is how new choices are added without a new version.

## 2. Type
`type.family`, a token. Each front end maps a family to fonts it already has; no font is downloaded or embedded.

| Value | Meaning |
|---|---|
| `sans` (default) | the platform's interface font |
| `mono` | a monospaced font |
| `serif` | a serif text font |
| `rounded` | a rounded sans where the platform has one, otherwise `sans` |

## 3. Shape
`shape.corners`, a token.

| Value | Meaning |
|---|---|
| `soft` (default) | bootleg's usual rounded corners |
| `square` | no rounding, pills included. Round controls that are circles (slider knobs) stay circles. |
| `round` | more rounding than usual |

## 4. Wordmark
`wordmark.style`, a token. In all of them the text is `bootleg`.

| Value | Meaning |
|---|---|
| `standard` (default) | `boot` regular, `leg` bold in the accent color |
| `mono` | the same, in the monospaced font |
| `block` | `leg` reversed out of a filled block of the accent color |

## 5. Effects
`effects`, an array of at most 8 tokens, no token twice. Effects are additions drawn by the player; a front end that cannot draw one skips it.

| Value | Meaning |
|---|---|
| `scanlines` | fine horizontal lines over the whole window, as on an old display. They never block input. |
| `glow` | a soft glow in the accent color around the wordmark and the main headings |
| `inverse_selection` | the selected or playing row is drawn reversed: the text color as background, the background color as text |

## 6. Graphics
`graphics`, an object of named slots. A reader ignores slots it does not know.

| Slot | Meaning |
|---|---|
| `cover_placeholder` | the mark shown where a track or album has no cover picture |

A slot's value is an object with one field, `path`: the outline of a one-color icon in a 24 by 24 box, drawn filled in the color of the surrounding text. `path` is 1 to 2000 characters from this set only: the SVG path command letters `MmLlHhVvCcSsQqTtAaZz`, the digits, space, comma, period, and minus. It starts with `M` or `m`. Anything else makes the skin invalid. The grammar is deliberately too small to carry anything but geometry.

## 7. Versions and compatibility
* A reader **ignores** fields, slots, and tokens it does not know (tokens fall back to the default), and a tool that rewrites a skin preserves them.
* `version` changes only for an incompatible change. A reader that meets a higher `version` than it knows refuses the skin and says why.
* The `theme` inside a skin follows the theme format's own version rule. A skin whose theme the reader refuses is refused.
* A skin that fails any rule is refused as a whole. A front end then keeps its current look.

## 8. Validation results
A validator returns the first failing rule as a code, checked in this order. `skin_cases.json` is the single set of test vectors; implementations in every language return the same code for each case.

| Code | Meaning |
|---|---|
| `not_object` | the document is not a JSON object |
| `format` | `format` is not `bootleg-skin` |
| `version` | `version` is not a positive integer |
| `version_newer` | `version` is higher than the reader knows |
| `id` | `id` breaks its rule |
| `name` | `name` breaks its rule |
| `theme` | `theme` is not a valid theme. The result carries the theme validator's own result as `detail`. |
| `type` | `type` is present and is not an object, or `family` is present and is not a token |
| `shape` | the same for `shape` and `corners` |
| `wordmark` | the same for `wordmark` and `style` |
| `effects` | `effects` is present and is not an array of at most 8 distinct tokens |
| `graphics` | `graphics` is present and is not an object, or a known slot is not an object with a valid `path` |

## 9. The standard set
`standard.json` lists the standard skins in menu order under `skins`. Every id in it has a file in `skins/`, and every file there is listed. The theme inside each standard skin meets the legibility rules of `theme_format.md` §6.

The standard skins are bootleg's own. `scanline` recalls the one-color displays of early portable players in general; it uses no other maker's marks, names, artwork, or typefaces.

## 10. History
* **1** (2026-11-28, draft): first version.
