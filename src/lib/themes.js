// Themes: reading and applying bootleg theme format 1. The format, its test vectors, and the standard themes live in
// vendor/bootleg-ui/ (a copy of bootleg-pod's contracts/ui/; see SOURCE.json there). The rules are in theme_format.md;
// this file implements them and must return the same result as every other reader for theme_cases.json.
// No UI here (themes-ui.js), and the checks are pure so the build and the tests can run them in Node.

export const THEME_FORMAT = 'bootleg-theme';
export const THEME_VERSION = 1;
/** The color roles of format 1, in the order of theme_format.md §2 (the order failures are reported in). */
export const COLOR_KEYS = ['bg', 'well', 'rail', 'panel', 'panel2', 'hover', 'line', 'stage', 'ink', 'muted', 'faint',
  'accent', 'accent_hover', 'on_accent', 'accent2', 'sel', 'sel_line', 'ok', 'warn', 'bad', 'star', 'info'];
/** Where the main window leaves the theme in use, for the mini player window (and for the next start, before the catalog loads). */
export const STORED_THEME_KEY = 'theme.applied';
const STORAGE_PREFIX = 'bootleg.';     // app.js's settings store writes its keys under this
const ID_RULE = /^[a-z0-9][a-z0-9-]{0,39}$/, COLOR_RULE = /^#[0-9a-fA-F]{6}$/, NAME_MAX = 40;

/**
 * Check a parsed theme document against format 1. Returns `{ result: 'ok' }` or the first failing rule as
 * `{ result: <code>, key? }` (codes: theme_format.md §5). Unknown fields and unknown color keys are ignored.
 */
export function checkTheme(t) {
  if (t === null || typeof t !== 'object' || Array.isArray(t)) return { result: 'not_object' };
  if (t.format !== THEME_FORMAT) return { result: 'format' };
  if (!Number.isInteger(t.version) || t.version < 1) return { result: 'version' };
  if (t.version > THEME_VERSION) return { result: 'version_newer' };
  if (typeof t.id !== 'string' || !ID_RULE.test(t.id)) return { result: 'id' };
  if (typeof t.name !== 'string' || !t.name.length || t.name.length > NAME_MAX) return { result: 'name' };
  if (t.scheme !== 'dark' && t.scheme !== 'light') return { result: 'scheme' };
  const c = t.colors;
  if (c === null || typeof c !== 'object' || Array.isArray(c)) return { result: 'colors' };
  const missing = COLOR_KEYS.find(k => !Object.hasOwn(c, k)); if (missing) return { result: 'color_missing', key: missing };
  const invalid = COLOR_KEYS.find(k => typeof c[k] !== 'string' || !COLOR_RULE.test(c[k])); if (invalid) return { result: 'color_invalid', key: invalid };
  return { result: 'ok' };
}
export const isTheme = t => checkTheme(t).result === 'ok';

/** The CSS custom properties for a checked theme: `accent_hover` becomes `--accent-hover`. Only the known roles are written. */
export function cssVars(theme) {
  return Object.fromEntries(COLOR_KEYS.map(k => ['--' + k.replaceAll('_', '-'), theme.colors[k].toLowerCase()]));
}
/** The default theme as a stylesheet (the build writes it to theme.css, so every page has colors before any script runs). */
export function cssText(theme) {
  return `:root { color-scheme: ${theme.scheme}; ${Object.entries(cssVars(theme)).map(([k, v]) => `${k}: ${v};`).join(' ')} }\n`;
}

// ---- legibility (theme_format.md §6; the rules themselves are data, in standard.json)
const luminance = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** WCAG 2 contrast ratio of two `#rrggbb` colors, 1 to 21. */
export function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
/** Every pair in `rules` ([{ fg: [...], on: [...], min }]) that a theme misses, as `{ fg, on, min, ratio }`. */
export function legibilityFailures(theme, rules) {
  const out = [];
  for (const r of rules) for (const fg of r.fg) for (const on of r.on) { const ratio = contrast(theme.colors[fg], theme.colors[on]); if (ratio < r.min) out.push({ fg, on, min: r.min, ratio }); }
  return out;
}

// ---- choosing and applying
/** The setting value that means "follow the system's dark or light setting". */
export const FOLLOW_SYSTEM = 'system';
/**
 * The theme a setting names. `catalog` is themes.json: `{ standard: { default, system: { dark, light }, themes: [ids] }, themes: [theme] }`.
 * An id that is not in the catalog (a theme removed since it was chosen) falls back to the default, never to nothing.
 */
export function resolveTheme(setting, catalog, prefersDark) {
  const byId = new Map(catalog.themes.map(t => [t.id, t])), std = catalog.standard;
  const id = setting === FOLLOW_SYSTEM ? (prefersDark ? std.system.dark : std.system.light) : setting;
  return byId.get(id) || byId.get(std.default);
}
/** Put a theme on a document. Refuses (returns false, changes nothing) unless the theme passes checkTheme. */
export function applyTheme(theme, root = document.documentElement) {
  if (!isTheme(theme)) return false;
  for (const [k, v] of Object.entries(cssVars(theme))) root.style.setProperty(k, v);
  root.style.colorScheme = theme.scheme; root.dataset.theme = theme.id;
  return true;
}
/**
 * For a window that has no settings of its own (the mini player): use the theme the main window left in storage, and
 * follow it when it changes. Storage that is missing or unreadable leaves the default theme from theme.css.
 */
export function followStoredTheme(storage = globalThis.localStorage, root = document.documentElement) {
  const key = STORAGE_PREFIX + STORED_THEME_KEY;
  const use = raw => { try { if (raw) applyTheme(JSON.parse(raw), root); } catch { /* not JSON: keep the current theme */ } };
  try { use(storage.getItem(key)); } catch { /* storage blocked: keep the default */ }
  addEventListener('storage', e => { if (e.key === key) use(e.newValue); });
}
