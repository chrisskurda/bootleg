// Skins: reading and applying bootleg skin format 1 (vendor/bootleg-ui/skin_format.md). A skin is a theme plus choices
// from fixed lists: font family, corner shape, wordmark treatment, effects, and a cover-placeholder outline. Everything
// a skin says reaches the page as one of the values in this file or as checked path data, never as text it wrote itself.
// The matching styles are in skin.css. Must return the same result as every other reader for skin_cases.json.
import { checkTheme, applyTheme, resolveTheme, STORED_THEME_KEY } from './themes.js';

export const SKIN_FORMAT = 'bootleg-skin';
export const SKIN_VERSION = 1;
/** The choices this reader knows (skin_format.md §2 to §6). The first of each list is the default. */
export const FAMILIES = ['sans', 'mono', 'serif', 'rounded'], CORNERS = ['soft', 'square', 'round'], WORDMARKS = ['standard', 'mono', 'block'];
export const EFFECTS = ['scanlines', 'glow', 'inverse_selection'], SLOTS = ['cover_placeholder'];
const MAX_EFFECTS = 8, PATH_MAX = 2000, NAME_MAX = 40;
const ID_RULE = /^[a-z0-9][a-z0-9-]{0,39}$/, TOKEN_RULE = /^[a-z][a-z0-9_]{0,23}$/, PATH_RULE = /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9 ,.-]*$/;
/** How much the stylesheets' corner radii are multiplied by (they are written as calc(Npx * var(--r, 1))). */
const CORNER_SCALE = { soft: 1, square: 0, round: 1.6 };
const FONT_STACKS = {
  sans: 'system-ui,-apple-system,"Segoe UI",sans-serif', mono: 'ui-monospace,"SF Mono",Menlo,Consolas,monospace',
  serif: 'ui-serif,Georgia,"Times New Roman",serif', rounded: 'ui-rounded,"SF Pro Rounded","Nunito",system-ui,sans-serif',
};
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isToken = v => typeof v === 'string' && TOKEN_RULE.test(v);
const isPath = v => typeof v === 'string' && v.length >= 1 && v.length <= PATH_MAX && PATH_RULE.test(v);
/** An optional `{ [field]: token }` object: absent is fine, present must be an object whose field, if present, is a token. */
const choiceOk = (obj, field) => obj === undefined || (isObject(obj) && (obj[field] === undefined || isToken(obj[field])));

/**
 * Check a parsed skin document against format 1. Returns `{ result: 'ok' }` or the first failing rule as
 * `{ result: <code>, detail? }` (codes: skin_format.md §8). Unknown fields, slots, and well-formed tokens are not errors.
 */
export function checkSkin(s) {
  if (!isObject(s)) return { result: 'not_object' };
  if (s.format !== SKIN_FORMAT) return { result: 'format' };
  if (!Number.isInteger(s.version) || s.version < 1) return { result: 'version' };
  if (s.version > SKIN_VERSION) return { result: 'version_newer' };
  if (typeof s.id !== 'string' || !ID_RULE.test(s.id)) return { result: 'id' };
  if (typeof s.name !== 'string' || !s.name.length || s.name.length > NAME_MAX) return { result: 'name' };
  const theme = checkTheme(s.theme); if (theme.result !== 'ok') return { result: 'theme', detail: theme };
  if (!choiceOk(s.type, 'family')) return { result: 'type' };
  if (!choiceOk(s.shape, 'corners')) return { result: 'shape' };
  if (!choiceOk(s.wordmark, 'style')) return { result: 'wordmark' };
  const e = s.effects;
  if (e !== undefined && !(Array.isArray(e) && e.length <= MAX_EFFECTS && e.every(isToken) && new Set(e).size === e.length)) return { result: 'effects' };
  const g = s.graphics;
  if (g !== undefined && !(isObject(g) && SLOTS.every(slot => g[slot] === undefined || (isObject(g[slot]) && isPath(g[slot].path))))) return { result: 'graphics' };
  return { result: 'ok' };
}
export const isSkin = s => checkSkin(s).result === 'ok';

const known = (list, value) => (list.includes(value) ? value : list[0]);      // a token this reader does not know means the default
/**
 * What a checked skin resolves to on this reader: every choice one of the known values, effects limited to the known
 * ones, and each slot's path (or null). Pure, so the tests can read it.
 */
export function skinChoices(skin) {
  return {
    family: known(FAMILIES, skin.type?.family), corners: known(CORNERS, skin.shape?.corners), wordmark: known(WORDMARKS, skin.wordmark?.style),
    effects: (skin.effects || []).filter(x => EFFECTS.includes(x)),
    slots: Object.fromEntries(SLOTS.map(slot => [slot, skin.graphics?.[slot]?.path ?? null])),
  };
}
/** A checked path as a CSS mask image. The path grammar has no quote, bracket, or percent sign, so it cannot leave the attribute. */
const maskOf = path => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${path}"/></svg>`)}")`;

/** Take a skin's extras off a document (its theme colors are left for the next applyTheme to replace). */
export function clearSkin(root = document.documentElement) {
  for (const name of ['--sans', '--r', '--ph-mask']) root.style.removeProperty(name);
  delete root.dataset.skin; delete root.dataset.wordmark; delete root.dataset.effects; delete root.dataset.graphics;
}
/** Put a skin on a document: its theme, then its choices. Refuses (returns false, changes nothing) unless it passes checkSkin. */
export function applySkin(skin, root = document.documentElement) {
  if (!isSkin(skin)) return false;
  const c = skinChoices(skin);
  applyTheme(skin.theme, root); clearSkin(root);
  root.dataset.skin = skin.id;
  if (c.family !== FAMILIES[0]) root.style.setProperty('--sans', FONT_STACKS[c.family]);
  if (c.corners !== CORNERS[0]) root.style.setProperty('--r', String(CORNER_SCALE[c.corners]));
  if (c.wordmark !== WORDMARKS[0]) root.dataset.wordmark = c.wordmark;
  if (c.effects.length) root.dataset.effects = c.effects.join(' ');
  if (c.slots.cover_placeholder) { root.style.setProperty('--ph-mask', maskOf(c.slots.cover_placeholder)); root.dataset.graphics = 'cover_placeholder'; }
  return true;
}
/** Apply a look, which is a skin or a plain theme, told apart by its `format`. A plain theme takes any skin's extras off. */
export function applyLook(doc, root = document.documentElement) {
  if (doc?.format === SKIN_FORMAT) return applySkin(doc, root);
  if (!applyTheme(doc, root)) return false;
  clearSkin(root); return true;
}

// ---- choosing
/** A setting that names a skin is this prefix and the skin's id. Theme and skin ids cannot contain a colon, so the two never collide. */
export const SKIN_PREFIX = 'skin:';

/**
 * The look a setting names: a skin, a theme, or the system pair. `catalog` is themes.json. Anything that no longer
 * exists falls back to the default theme, never to nothing.
 */
export function resolveLook(setting, catalog, prefersDark) {
  const skin = typeof setting === 'string' && setting.startsWith(SKIN_PREFIX) ? (catalog.skins || []).find(s => s.id === setting.slice(SKIN_PREFIX.length)) : null;
  return skin || resolveTheme(setting, catalog, prefersDark);
}

/**
 * For a window that has no settings of its own (the mini player): use the look the main window left in storage, and
 * follow it when it changes. Storage that is missing or unreadable leaves the default theme from theme.css.
 */
export function followStoredLook(storage = globalThis.localStorage, root = document.documentElement) {
  const key = 'bootleg.' + STORED_THEME_KEY;      // app.js's settings store writes its keys under this prefix
  const use = raw => { try { if (raw) applyLook(JSON.parse(raw), root); } catch { /* not JSON: keep the current look */ } };
  try { use(storage.getItem(key)); } catch { /* storage blocked: keep the default */ }
  addEventListener('storage', e => { if (e.key === key) use(e.newValue); });
}
