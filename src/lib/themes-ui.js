// Settings → Appearance: choosing a look (a theme or a skin), and keeping the window on it. Rules and checks: themes.js, skins.js.
import { FOLLOW_SYSTEM, STORED_THEME_KEY } from '/lib/themes.js';
import { applyLook, resolveLook, SKIN_PREFIX } from '/lib/skins.js';

const SWATCH_ROLES = ['bg', 'panel', 'ink', 'accent', 'accent2'];      // enough to tell two looks apart at a glance
const themeOf = look => look.theme || look;      // a skin carries its theme; a theme is one

/**
 * `store` is the app's settings store; `get` / `set` read and write the look setting (a theme id, FOLLOW_SYSTEM,
 * SKIN_PREFIX + a skin id, or nothing for the default). The catalog (themes.json, written by the build) arrives after
 * the first paint, so the look used last time is applied at once from the store.
 */
export function initThemes({ h, store, get, set, toast }) {
  const system = matchMedia('(prefers-color-scheme: dark)');
  let catalog = null, current = null;
  const use = () => {
    if (!catalog) return;
    current = resolveLook(get() || catalog.standard.default, catalog, system.matches);
    if (applyLook(current)) store.set(STORED_THEME_KEY, current);
  };
  applyLook(store.get(STORED_THEME_KEY, null));
  const ready = fetch('/themes.json').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(j => { catalog = j; use(); })
    .catch(e => toast('Themes could not be loaded: ' + (e.message || e), true));
  system.addEventListener('change', () => { if (get() === FOLLOW_SYSTEM) use(); });

  const swatches = look => h('span', { class: 'swatches', 'aria-hidden': 'true' }, ...SWATCH_ROLES.map(k => h('i', { style: 'background:' + themeOf(look).colors[k] })));
  /** The rows for the settings page; `row(label, hint, input)` is the page's own row builder. */
  function rows(row) {
    if (!catalog) { ready.then(() => { const at = document.getElementById('themeRow'); if (at && catalog) at.replaceWith(...rows(row).slice(1)); }); return [h('h3', {}, 'Appearance'), h('div', { id: 'themeRow', class: 'muted small' }, 'Loading themes…')]; }
    const byId = new Map(catalog.themes.map(t => [t.id, t])), std = catalog.standard, value = get() || std.default;
    const preview = h('span', { id: 'themeSwatches' }, swatches(current));
    const option = (v, label) => h('option', { value: v, selected: value === v }, label);
    const select = h('select', { id: 'set-theme', onchange: e => { set(e.target.value); use(); preview.replaceChildren(swatches(current)); } },
      option(FOLLOW_SYSTEM, `Match the system (${byId.get(std.system.dark).name} or ${byId.get(std.system.light).name})`),
      h('optgroup', { label: 'Themes' }, ...std.themes.map(id => option(id, byId.get(id).name))),
      (catalog.skins || []).length ? h('optgroup', { label: 'Skins' }, ...catalog.skins.map(s => option(SKIN_PREFIX + s.id, s.name))) : '');
    return [h('h3', {}, 'Appearance'),
      row('Theme or skin', 'A theme sets the colors of the bootleg window and the mini player. A skin also changes type, corners, the wordmark and a few effects. Pictures, the visualizer, and video keep their dark surround in every one.', h('span', { class: 'themepick' }, preview, select))];
  }
  /**
   * For the desktop self-test: does a light theme reach the pixels in this webview, tints included, and does a skin put
   * its corners and effects on? Returns true, or a string saying what was wrong. The look in use is put back either way.
   */
  async function selfTest(themeId = 'paper', skinId = 'scanline') {
    await ready; if (!catalog) return 'no catalog';
    const before = current, want = catalog.themes.find(t => t.id === themeId), skin = (catalog.skins || []).find(s => s.id === skinId);
    if (!want) return 'no theme ' + themeId; if (!skin) return 'no skin ' + skinId;
    const hexOf = css => { const m = css.match(/^rgba?\((\d+), (\d+), (\d+)/); return m ? '#' + m.slice(1).map(n => (+n).toString(16).padStart(2, '0')).join('') : css; };
    const probe = (cls, prop) => { const el = h('div', { class: cls, style: 'position:fixed;visibility:hidden' }); document.body.append(el); const c = getComputedStyle(el)[prop]; el.remove(); return c; };
    try {
      applyLook(want); const bg = hexOf(getComputedStyle(document.body).backgroundColor), tint = probe('toast bad', 'backgroundColor');
      applyLook(skin); const skinBg = hexOf(getComputedStyle(document.body).backgroundColor), corner = probe('btn', 'borderTopLeftRadius'), lines = getComputedStyle(document.body, '::after').content;
      applyLook(before); const darkTint = probe('toast bad', 'backgroundColor'), cornerBack = probe('btn', 'borderTopLeftRadius');
      if (bg !== want.colors.bg.toLowerCase()) return `background ${bg}, wanted ${want.colors.bg}`;
      if (!tint || tint === darkTint || /^rgba\(0, 0, 0, 0\)$/.test(tint)) return `tint did not follow the theme: ${tint}`;
      if (skinBg !== skin.theme.colors.bg.toLowerCase()) return `skin background ${skinBg}, wanted ${skin.theme.colors.bg}`;
      if (skin.shape?.corners === 'square' && parseFloat(corner) !== 0) return `skin corners ${corner}, wanted square`;
      if ((skin.effects || []).includes('scanlines') && lines !== '""') return `no scanlines: ${lines}`;
      if (parseFloat(cornerBack) === 0 || document.documentElement.dataset.skin) return 'the skin did not come off';
      return hexOf(getComputedStyle(document.body).backgroundColor) === themeOf(before).colors.bg.toLowerCase() || 'the look in use did not come back';
    } finally { applyLook(before); }
  }
  return { rows, ready, selfTest, get current() { return current; } };
}
