// Skins: the reader (src/lib/skins.js) against the format's shared cases, the standard skins, and what a skin is allowed
// to put on a page.   node tests/skins.test.mjs
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { checkSkin, isSkin, skinChoices, applySkin, applyLook, clearSkin, resolveLook, SKIN_PREFIX, SKIN_VERSION, FAMILIES, CORNERS, WORDMARKS, EFFECTS, SLOTS } from '../src/lib/skins.js';
import { legibilityFailures } from '../src/lib/themes.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), UI = path.join(root, 'vendor/bootleg-ui');
const json = p => JSON.parse(fs.readFileSync(path.join(UI, p), 'utf8')), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- the shared cases
const cases = json('skin_cases.json');
t('this reader is for the version the cases were written for', cases.reader_version === SKIN_VERSION);
t('the choices this reader knows are the spec’s, defaults first', same(cases.tokens, { family: FAMILIES, corners: CORNERS, wordmark: WORDMARKS, effects: EFFECTS, slots: SLOTS }));
const wrong = cases.cases.filter(c => { const r = checkSkin(c.skin); return r.result !== c.result || !same(r.detail || null, c.detail || null); });
t(`all ${cases.cases.length} shared cases give the expected result`, cases.cases.length >= 35 && !wrong.length, wrong.map(c => `${c.name}: got ${JSON.stringify(checkSkin(c.skin))}`).join(' | '));
t('the cases include accepted and refused skins', cases.cases.some(c => c.result === 'ok') && cases.cases.filter(c => c.result !== 'ok').length > 20);

// ---- the standard set
const std = json('standard.json'), files = fs.readdirSync(path.join(UI, 'skins')).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).sort();
t('standard.json lists every skin file and nothing else', same([...std.skins].sort(), files), files.join(', '));
const skins = std.skins.map(id => json(`skins/${id}.json`));
t('every standard skin is valid and its id is its file name', skins.every((s, i) => isSkin(s) && s.id === std.skins[i]));
for (const s of skins) { const f = legibilityFailures(s.theme, std.legibility); t(`${s.name}’s colors meet the legibility rules`, !f.length, f.map(x => `${x.fg} on ${x.on}: ${x.ratio.toFixed(2)} < ${x.min}`).join(', ')); }
const scan = skins.find(s => s.id === 'scanline');
t('Scanline is one color: every role has the same hue family (green-gray), none is a bright accent', Object.values(scan.theme.colors).every(c => { const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)); return g >= r && g >= b && Math.max(r, g, b) - Math.min(r, g, b) <= 24; }));

// ---- choices: unknown tokens mean the default, never an error and never passed through
t('Scanline resolves to its own choices', same(skinChoices(scan), { family: 'mono', corners: 'square', wordmark: 'mono', effects: ['scanlines', 'inverse_selection'], slots: { cover_placeholder: scan.graphics.cover_placeholder.path } }));
const future = { ...scan, type: { family: 'handwritten' }, shape: { corners: 'cut' }, wordmark: { style: 'stencil' }, effects: ['rain', 'glow'], graphics: { future_slot: { path: 'anything' } } };
t('a skin from a newer writer falls back choice by choice', isSkin(future) && same(skinChoices(future), { family: 'sans', corners: 'soft', wordmark: 'standard', effects: ['glow'], slots: { cover_placeholder: null } }));
t('a skin with only the required fields is all defaults', same(skinChoices({ format: scan.format, version: 1, id: 'bare', name: 'Bare', theme: scan.theme }), { family: 'sans', corners: 'soft', wordmark: 'standard', effects: [], slots: { cover_placeholder: null } }));

// ---- applying: only values from this reader's own lists, or checked path data, reach the page
const fakeRoot = () => { const set = {}; return { style: { setProperty: (k, v) => { set[k] = v; }, removeProperty: k => { delete set[k]; } }, dataset: {}, set }; };
const r1 = fakeRoot();
t('applying Scanline sets its theme, font, corner scale, wordmark, effects and placeholder', applySkin(scan, r1) === true && r1.set['--bg'] === scan.theme.colors.bg && /monospace$/.test(r1.set['--sans']) && r1.set['--r'] === '0' && r1.dataset.skin === 'scanline' && r1.dataset.wordmark === 'mono' && r1.dataset.effects === 'scanlines inverse_selection' && r1.dataset.graphics === 'cover_placeholder' && r1.style.colorScheme === 'light', JSON.stringify(r1.dataset));
t('the placeholder reaches the page as an encoded data address with the path inside', r1.set['--ph-mask'].startsWith('url("data:image/svg+xml,%3Csvg') && r1.set['--ph-mask'].includes(encodeURIComponent(scan.graphics.cover_placeholder.path)) && !/[<>]/.test(r1.set['--ph-mask']));
const r2 = fakeRoot(); applySkin(future, r2);
t('unknown choices put nothing on the page', !('--sans' in r2.set) && !('--r' in r2.set) && !r2.dataset.wordmark && r2.dataset.effects === 'glow' && !r2.dataset.graphics);
for (const [name, hostile] of [
  ['a font stack carrying CSS', { ...scan, type: { family: 'x;} body{display:none' } }],
  ['a path carrying markup', { ...scan, graphics: { cover_placeholder: { path: 'M0 0"/><script>alert(1)</script>' } } }],
  ['a theme color carrying CSS', { ...scan, theme: { ...scan.theme, colors: { ...scan.theme.colors, bg: 'red; background: url(//example.invalid)' } } }],
  ['a newer version', { ...scan, version: 2 }]]) { const r = fakeRoot(); t(`a skin with ${name} is refused whole: nothing is set`, applySkin(hostile, r) === false && !Object.keys(r.set).length && !Object.keys(r.dataset).length); }
applyLook(json('themes/moss.json'), r1);
t('a plain theme after a skin takes every extra off and keeps only the theme', r1.set['--bg'] === '#0c120f' && !('--sans' in r1.set) && !('--r' in r1.set) && !('--ph-mask' in r1.set) && same(r1.dataset, { theme: 'moss' }), JSON.stringify(r1.dataset));
const r3 = fakeRoot(); applySkin(scan, r3); applySkin({ ...scan, id: 'bare', type: undefined, shape: undefined, wordmark: undefined, effects: undefined, graphics: undefined }, r3);
t('a second skin does not inherit the first one’s extras', !('--sans' in r3.set) && !('--r' in r3.set) && !r3.dataset.effects && r3.dataset.skin === 'bare');
t('applyLook refuses nothing-like values', applyLook(null, fakeRoot()) === false && applyLook({ format: 'bootleg-skin' }, fakeRoot()) === false);
const r4 = fakeRoot(); applySkin(scan, r4); clearSkin(r4); t('clearSkin leaves the colors for the next theme', r4.set['--bg'] === scan.theme.colors.bg && !r4.dataset.skin);

// ---- choosing
const catalog = { standard: std, themes: std.themes.map(id => json(`themes/${id}.json`)), skins };
t('a setting names its skin', resolveLook(SKIN_PREFIX + 'scanline', catalog, true).format === 'bootleg-skin');
t('a skin that no longer exists falls back to the default theme', resolveLook(SKIN_PREFIX + 'gone', catalog, true).id === std.default);
t('a theme id still names a theme, even one that a skin shares', resolveLook('paper', catalog, true).format === 'bootleg-theme' && resolveLook('scanline', catalog, true).id === std.default);

// ---- the stylesheets
const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8'), mini = fs.readFileSync(path.join(root, 'src/mini.html'), 'utf8');
const fixedRadii = [...(css + mini).matchAll(/border-radius: (\d+)px/g)].filter(m => m[1] !== '0');
t('every corner radius in the stylesheets scales with the skin', !fixedRadii.length && (css.match(/calc\(\d+px \* var\(--r, 1\)\)/g) || []).length > 50, fixedRadii.map(m => m[0]).join(', '));

console.log(bad ? `\n${bad} FAILED` : '\nall skin tests pass'); process.exit(bad ? 1 : 0);
