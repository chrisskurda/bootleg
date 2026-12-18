#!/usr/bin/env node
// Assembles dist/ — the static app both the browser and the Tauri shell serve:
//   src/*  +  the vendored visualizer (core/, packs/)  +  packs.json (the manifests, so the app can list packs without a server)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dist = path.join(root, 'dist'), VIS = path.join(root, 'vendor/bootleg-vizualizer');
fs.rmSync(dist, { recursive: true, force: true }); fs.mkdirSync(dist, { recursive: true });
fs.cpSync(path.join(root, 'src'), dist, { recursive: true, filter: s => !s.endsWith('.test.mjs') && !s.endsWith('CHANGELOG.md') });      // tests and changelogs of the features in src/features are not shipped
for (const d of ['core', 'packs']) fs.cpSync(path.join(VIS, d), path.join(dist, 'vendor/bootleg-vizualizer', d), { recursive: true, filter: s => !path.relative(VIS, s).split(path.sep).includes('cache') });      // (relative: the checkout itself may sit under a "cache" folder)
fs.copyFileSync(path.join(VIS, 'LICENSE'), path.join(dist, 'vendor/bootleg-vizualizer/LICENSE'));
const packs = fs.readdirSync(path.join(VIS, 'packs')).filter(n => fs.existsSync(path.join(VIS, 'packs', n, 'pack.json'))).map(n => { const m = JSON.parse(fs.readFileSync(path.join(VIS, 'packs', n, 'pack.json'), 'utf8')); return { id: n, ...m, page: m.page || 'index.html' }; });
fs.writeFileSync(path.join(dist, 'packs.json'), JSON.stringify(packs));
// features: parts of the app that a person can turn off (src/features/<id>/feature.json + an ES module, already copied above with src/).
// Listed in features.json; loaded only when turned on. They are core code, not plugins: no spec, no manifest rules (docs/PLUGIN-SPEC.md §0).
const featList = []; const featSrc = path.join(root, 'src/features');
if (fs.existsSync(featSrc)) for (const id of fs.readdirSync(featSrc)) { const mf = path.join(featSrc, id, 'feature.json'); if (!fs.existsSync(mf)) continue; const m = JSON.parse(fs.readFileSync(mf, 'utf8')); featList.push({ ...m, id: m.id || id, entry: `/features/${id}/${m.entry || 'index.js'}` }); }
fs.writeFileSync(path.join(dist, 'features.json'), JSON.stringify(featList));
// extensions: optional add-ons in extensions/<id>/ (extension.json + an ES module). Listed in extensions.json; loaded only when enabled.
const extList = []; const extSrc = path.join(root, 'extensions');
if (fs.existsSync(extSrc)) for (const id of fs.readdirSync(extSrc)) { const mf = path.join(extSrc, id, 'extension.json'); if (!fs.existsSync(mf)) continue; const m = JSON.parse(fs.readFileSync(mf, 'utf8')); fs.cpSync(path.join(extSrc, id), path.join(dist, 'extensions', id), { recursive: true, filter: s => !s.endsWith('.test.mjs') }); extList.push({ ...m, id: m.id || id, entry: `/extensions/${id}/${m.entry || 'index.js'}` }); }
fs.writeFileSync(path.join(dist, 'extensions.json'), JSON.stringify(extList));
// plugins (spec 2, docs/PLUGIN-SPEC.md): plugins/<id>/plugin.json + the JS entry. The native/ crate and fixtures/ are not
// shipped as files (native code is compiled into the app behind its Cargo feature). Listed in plugins.json.
const plugList = []; const plugSrc = path.join(root, 'plugins');
if (fs.existsSync(plugSrc)) for (const id of fs.readdirSync(plugSrc)) {
  const mf = path.join(plugSrc, id, 'plugin.json'); if (!fs.existsSync(mf)) continue; const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  if (!/^2\./.test(String(m.spec || ''))) throw new Error(`plugins/${id}: spec ${m.spec} is not supported by this build (2.x)`);
  fs.cpSync(path.join(plugSrc, id), path.join(dist, 'plugins', id), { recursive: true, filter: s => { const r = path.relative(path.join(plugSrc, id), s).split(path.sep)[0]; return r !== 'native' && r !== 'fixtures' && !s.endsWith('.test.mjs'); } });
  plugList.push({ ...m, id: m.id || id, entry: `/plugins/${id}/${m.entry || 'index.js'}` });
}
fs.writeFileSync(path.join(dist, 'plugins.json'), JSON.stringify(plugList));
// themes: the standard set from vendor/bootleg-ui (a copy of bootleg-pod's contracts/ui). themes.json is what Settings → Appearance
// lists; theme.css is the default theme as a stylesheet, so every page has its colors before any script runs.
const { checkTheme, cssText } = await import('../src/lib/themes.js'); const { checkSkin } = await import('../src/lib/skins.js');
const UI = path.join(root, 'vendor/bootleg-ui'), standard = JSON.parse(fs.readFileSync(path.join(UI, 'standard.json'), 'utf8'));
const themeList = standard.themes.map(id => { const t = JSON.parse(fs.readFileSync(path.join(UI, 'themes', id + '.json'), 'utf8')), c = checkTheme(t); if (c.result !== 'ok' || t.id !== id) throw new Error(`vendor/bootleg-ui/themes/${id}.json: ${c.result}${c.key ? ' ' + c.key : ''}`); return t; });
const skinList = (standard.skins || []).map(id => { const s = JSON.parse(fs.readFileSync(path.join(UI, 'skins', id + '.json'), 'utf8')), c = checkSkin(s); if (c.result !== 'ok' || s.id !== id) throw new Error(`vendor/bootleg-ui/skins/${id}.json: ${JSON.stringify(c)}`); return s; });
fs.writeFileSync(path.join(dist, 'themes.json'), JSON.stringify({ standard: { default: standard.default, system: standard.system, themes: standard.themes, skins: skinList.map(s => s.id) }, themes: themeList, skins: skinList }));
// device profiles (vendor/bootleg-devices, a copy of bootleg-pod's contracts/devices): devices.json is what the Devices page matches
const DEV = path.join(root, 'vendor/bootleg-devices/profiles');
const profiles = fs.existsSync(DEV) ? fs.readdirSync(DEV).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(fs.readFileSync(path.join(DEV, f), 'utf8'))).filter(p => p.format === 'bootleg-device-profile' && p.version === 1) : [];
fs.writeFileSync(path.join(dist, 'devices.json'), JSON.stringify({ profiles }));
// headphone EQ profiles (vendor/bootleg-headphones, a copy of bootleg-pod's contracts/audio; AutoEq, MIT): the catalog the Devices page and the equalizer read
const HP = path.join(root, 'vendor/bootleg-headphones/headphones.json');
if (fs.existsSync(HP)) { const c = JSON.parse(fs.readFileSync(HP, 'utf8')); if (c.format !== 'bootleg-headphone-eq' || c.version !== 1) throw new Error('vendor/bootleg-headphones/headphones.json: not headphone EQ format 1'); fs.copyFileSync(HP, path.join(dist, 'headphones.json')); fs.copyFileSync(path.join(root, 'vendor/bootleg-headphones/LICENSE-AutoEq'), path.join(dist, 'LICENSE-AutoEq')); }
fs.writeFileSync(path.join(dist, 'theme.css'), '/* Generated by scripts/build.mjs from vendor/bootleg-ui/themes/' + standard.default + '.json. Do not edit. */\n' + cssText(themeList.find(t => t.id === standard.default)));
// build stamp (shown in Settings): which commit this build is
import { execSync } from 'node:child_process';
let commit = process.env.GITHUB_SHA?.slice(0, 7) || ''; try { commit ||= execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* not a git checkout */ }
fs.writeFileSync(path.join(dist, 'build.json'), JSON.stringify({ commit, date: new Date().toISOString().slice(0, 10), version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version }));
console.log(`dist/ ready: ${packs.length} packs, ${plugList.length} plugins, ${featList.length} features, ${fs.readdirSync(dist).length} top-level entries`);
