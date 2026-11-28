// Settings → Appearance: choosing a theme, and keeping the window on it. Rules and checks: themes.js.
import { applyTheme, resolveTheme, FOLLOW_SYSTEM, STORED_THEME_KEY } from '/lib/themes.js';

const SWATCH_ROLES = ['bg', 'panel', 'ink', 'accent', 'accent2'];      // enough to tell two themes apart at a glance

/**
 * `store` is the app's settings store; `get` / `set` read and write the theme setting (a theme id, FOLLOW_SYSTEM, or
 * nothing for the default). The catalog (themes.json, written by the build) arrives after the first paint, so the theme
 * used last time is applied at once from the store.
 */
export function initThemes({ h, store, get, set, toast }) {
  const system = matchMedia('(prefers-color-scheme: dark)');
  let catalog = null, current = null;
  const use = () => {
    if (!catalog) return;
    current = resolveTheme(get() || catalog.standard.default, catalog, system.matches);
    if (applyTheme(current)) store.set(STORED_THEME_KEY, current);
  };
  applyTheme(store.get(STORED_THEME_KEY, null));
  const ready = fetch('/themes.json').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(j => { catalog = j; use(); })
    .catch(e => toast('Themes could not be loaded: ' + (e.message || e), true));
  system.addEventListener('change', () => { if (get() === FOLLOW_SYSTEM) use(); });

  const swatches = t => h('span', { class: 'swatches', 'aria-hidden': 'true' }, ...SWATCH_ROLES.map(k => h('i', { style: 'background:' + t.colors[k] })));
  /** The rows for the settings page; `row(label, hint, input)` is the page's own row builder. */
  function rows(row) {
    if (!catalog) { ready.then(() => { const at = document.getElementById('themeRow'); if (at && catalog) at.replaceWith(...rows(row).slice(1)); }); return [h('h3', {}, 'Appearance'), h('div', { id: 'themeRow', class: 'muted small' }, 'Loading themes…')]; }
    const byId = new Map(catalog.themes.map(t => [t.id, t])), std = catalog.standard, value = get() || std.default;
    const preview = h('span', { id: 'themeSwatches' }, swatches(current));
    const select = h('select', { id: 'set-theme', onchange: e => { set(e.target.value); use(); preview.replaceChildren(swatches(current)); } },
      h('option', { value: FOLLOW_SYSTEM, selected: value === FOLLOW_SYSTEM }, `Match the system (${byId.get(std.system.dark).name} or ${byId.get(std.system.light).name})`),
      ...std.themes.map(id => h('option', { value: id, selected: value === id }, byId.get(id).name)));
    return [h('h3', {}, 'Appearance'),
      row('Theme', 'The colors of the bootleg window and the mini player. Pictures, the visualizer, and video keep their dark surround in every theme.', h('span', { class: 'themepick' }, preview, select))];
  }
  /**
   * For the desktop self-test: does a light theme reach the pixels in this webview, tints included? Returns true, or a
   * string saying what was wrong. The theme in use is put back either way.
   */
  async function selfTest(id = 'paper') {
    await ready; if (!catalog) return 'no catalog';
    const before = current, want = catalog.themes.find(t => t.id === id); if (!want) return 'no theme ' + id;
    const hexOf = css => { const m = css.match(/^rgba?\((\d+), (\d+), (\d+)/); return m ? '#' + m.slice(1).map(n => (+n).toString(16).padStart(2, '0')).join('') : css; };
    const probe = cls => { const el = h('div', { class: cls, style: 'position:fixed;visibility:hidden' }); document.body.append(el); const c = getComputedStyle(el).backgroundColor; el.remove(); return c; };
    try {
      applyTheme(want); const bg = hexOf(getComputedStyle(document.body).backgroundColor), tint = probe('toast bad'); applyTheme(before);
      const darkTint = probe('toast bad');
      if (bg !== want.colors.bg.toLowerCase()) return `background ${bg}, wanted ${want.colors.bg}`;
      if (!tint || tint === darkTint || /^rgba\(0, 0, 0, 0\)$/.test(tint)) return `tint did not follow the theme: ${tint}`;
      return hexOf(getComputedStyle(document.body).backgroundColor) === before.colors.bg.toLowerCase() || 'the theme in use did not come back';
    } finally { applyTheme(before); }
  }
  return { rows, ready, selfTest, get current() { return current; } };
}
