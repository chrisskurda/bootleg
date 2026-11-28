// Themes: the reader (src/lib/themes.js) against the format's shared cases, the standard themes against the legibility
// rules, and the vendored copy against its recorded hashes.   node tests/themes.test.mjs
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { fileURLToPath } from 'node:url';
import { checkTheme, isTheme, COLOR_KEYS, THEME_VERSION, cssVars, cssText, contrast, legibilityFailures, resolveTheme, applyTheme, FOLLOW_SYSTEM } from '../src/lib/themes.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), UI = path.join(root, 'vendor/bootleg-ui');
const json = p => JSON.parse(fs.readFileSync(path.join(UI, p), 'utf8'));

// ---- the vendored copy is the one SOURCE.json describes (vendor/ is read-only)
const source = json('SOURCE.json'), onDisk = [];
const walk = d => { for (const e of fs.readdirSync(path.join(UI, d), { withFileTypes: true })) { const rel = path.posix.join(d, e.name); if (e.isDirectory()) walk(rel); else if (rel !== 'SOURCE.json') onDisk.push(rel); } }; walk('');
t('the vendored theme files are exactly the ones SOURCE.json lists', JSON.stringify(onDisk.sort()) === JSON.stringify(Object.keys(source.files).sort()), onDisk.length + ' files');
const edited = Object.entries(source.files).filter(([name, hash]) => crypto.createHash('sha256').update(fs.readFileSync(path.join(UI, name))).digest('hex') !== hash).map(([name]) => name);
t('no vendored theme file was edited here', !edited.length, edited.join(', '));
t('SOURCE.json names the commit the copy was taken from', /^[0-9a-f]{40}$/.test(source.commit) && source.repository === 'bootleg-pod');

// ---- the shared cases: every reader of the format must agree on these
const cases = json('theme_cases.json');
t('this reader is for the version the cases were written for', cases.reader_version === THEME_VERSION);
t('the color roles and their order are the spec’s', JSON.stringify(cases.color_keys) === JSON.stringify(COLOR_KEYS), COLOR_KEYS.length + ' roles');
const wrong = cases.cases.filter(c => { const r = checkTheme(c.theme); return r.result !== c.result || (r.key || null) !== (c.key || null); });
t(`all ${cases.cases.length} shared cases give the expected result`, cases.cases.length >= 30 && !wrong.length, wrong.map(c => `${c.name}: got ${JSON.stringify(checkTheme(c.theme))}`).join(' | '));
t('the cases include both accepted and refused themes', cases.cases.some(c => c.result === 'ok') && cases.cases.some(c => c.result !== 'ok'));

// ---- the standard set
const std = json('standard.json'), files = fs.readdirSync(path.join(UI, 'themes')).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).sort();
t('standard.json lists every theme file and nothing else', JSON.stringify([...std.themes].sort()) === JSON.stringify(files), files.join(', '));
const themes = std.themes.map(id => json(`themes/${id}.json`));
t('every standard theme is valid and its id is its file name', themes.every((th, i) => isTheme(th) && th.id === std.themes[i]));
t('theme names are unique', new Set(themes.map(th => th.name)).size === themes.length);
const byId = new Map(themes.map(th => [th.id, th]));
t('the default and the system pair exist, and the pair is one dark and one light', isTheme(byId.get(std.default)) && byId.get(std.system.dark)?.scheme === 'dark' && byId.get(std.system.light)?.scheme === 'light');
t('contrast is the WCAG ratio (black on white is 21, a color on itself is 1)', Math.abs(contrast('#000000', '#ffffff') - 21) < 1e-9 && contrast('#7c8cff', '#7C8CFF') === 1);
t('there are legibility rules, and each names known roles', std.legibility.length >= 5 && std.legibility.every(r => [...r.fg, ...r.on].every(k => COLOR_KEYS.includes(k)) && r.min >= 3));
for (const th of themes) { const f = legibilityFailures(th, std.legibility); t(`${th.name} meets the legibility rules`, !f.length, f.map(x => `${x.fg} on ${x.on}: ${x.ratio.toFixed(2)} < ${x.min}`).join(', ')); }
const washed = { ...byId.get('bootleg-dark'), colors: { ...byId.get('bootleg-dark').colors, muted: '#30364d' } };
t('…and a theme with unreadable secondary text does not', legibilityFailures(washed, std.legibility).some(x => x.fg === 'muted'));

// ---- choosing
const catalog = { standard: std, themes };
t('a setting names its theme', resolveTheme('moss', catalog, true).id === 'moss');
t('“match the system” follows dark and light', resolveTheme(FOLLOW_SYSTEM, catalog, true).id === std.system.dark && resolveTheme(FOLLOW_SYSTEM, catalog, false).id === std.system.light);
t('a theme that no longer exists falls back to the default', resolveTheme('gone', catalog, false).id === std.default);

// ---- applying
const vars = cssVars(byId.get('bootleg-dark'));
t('roles become CSS variables, underscores as hyphens', vars['--accent-hover'] === '#95a2ff' && vars['--on-accent'] === '#0b0e1d' && Object.keys(vars).length === COLOR_KEYS.length);
t('a color key the reader does not know is never written out', !Object.keys(cssVars({ ...byId.get('paper'), colors: { ...byId.get('paper').colors, future_role: '#123456' } })).includes('--future-role'));
t('the default stylesheet carries the scheme and every role', cssText(byId.get('bootleg-light')).startsWith(':root { color-scheme: light; --bg: #eef0f6;') && cssText(byId.get('bootleg-light')).split('--').length - 1 === COLOR_KEYS.length);
const fakeRoot = () => { const set = {}; return { style: { setProperty: (k, v) => { set[k] = v; } }, dataset: {}, set }; };
const r1 = fakeRoot(); t('applying a theme sets its variables, scheme and id', applyTheme(byId.get('ember'), r1) === true && r1.set['--accent'] === '#ff9d4d' && r1.style.colorScheme === 'dark' && r1.dataset.theme === 'ember');
const r2 = fakeRoot(), hostile = { ...byId.get('ember'), colors: { ...byId.get('ember').colors, bg: 'red; background: url(//example.invalid)' } };
t('a theme that fails the check is refused whole: nothing is set', applyTheme(hostile, r2) === false && !Object.keys(r2.set).length && !r2.dataset.theme);
t('nothing and junk are refused too', applyTheme(null, fakeRoot()) === false && applyTheme('bootleg-dark', fakeRoot()) === false);

// ---- the stylesheets take their colors from the theme
const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8'), used = new Set([...css.matchAll(/var\(--([a-z0-9-]+)/g)].map(m => m[1]));
const defined = new Set([...COLOR_KEYS.map(k => k.replaceAll('_', '-')), ...[...css.matchAll(/(?:^|[\s;{])--([a-z0-9-]+)\s*:/g)].map(m => m[1])]);
const undefinedVars = [...used].filter(v => !defined.has(v));
t('style.css uses no variable that neither the theme nor the stylesheet defines', !undefinedVars.length, undefinedVars.join(', '));
t('style.css does not define a theme role itself (the theme is the one home)', !COLOR_KEYS.some(k => new RegExp(`(?:^|[\\s;{])--${k.replaceAll('_', '-')}\\s*:`).test(css)));

console.log(bad ? `\n${bad} FAILED` : '\nall theme tests pass'); process.exit(bad ? 1 : 0);
