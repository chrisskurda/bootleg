// First-run setup and Settings → Features in a real browser: a new install is asked once, everything optional starts off, hiding a
// page hides its nav button, turning a plugin on loads it and off unloads it.   node tests/features.browser.test.mjs
import { chromium } from 'playwright-core'; import { spawn, spawnSync } from 'node:child_process'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = 8600 + Math.floor(Math.random() * 90);
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
spawnSync('node', ['scripts/build.mjs'], { cwd: root, stdio: 'inherit' });
const srv = spawn('node', ['scripts/serve.mjs', '--port', String(PORT)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }); await new Promise((ok, no) => { srv.stdout.on('data', d => /bootleg:/.test(d) && ok()); srv.on('exit', () => no(new Error('server exited'))); });
const browser = await chromium.launch({ channel: 'chrome' }), ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } }), pg = await ctx.newPage(), errs = [];
pg.on('pageerror', e => errs.push(e.message));
const url = `http://127.0.0.1:${PORT}/`, row = (scope, name) => pg.locator(`${scope} .srow`).filter({ has: pg.locator('b', { hasText: new RegExp(`^${name}`) }) }).first(), navShown = v => pg.locator(`.nav[data-view="${v}"]`).isVisible();

await pg.goto(url); await pg.waitForSelector('dialog.setupdlg[open]');
t('a new install is asked what to use', true);
t('everything optional starts off in the setup (no plugin ticked)', await pg.locator('dialog.setupdlg input:checked').count() === (await pg.locator('dialog.setupdlg .farea:has-text("Pages") ~ label input:checked').count()), 'only pages are ticked');
await row('dialog.setupdlg', 'Shows').locator('input').uncheck();
await row('dialog.setupdlg', 'MusicBrainz').locator('input').check();
await pg.click('#setupDone'); await pg.waitForFunction(() => !document.querySelector('dialog.setupdlg'));
t('Done turns on what was ticked and hides what was unticked', await pg.evaluate(() => window.__bootleg.extensions.running.has('musicbrainz')) && !(await navShown('shows')) && await navShown('artists'));
t('the plugins that were not ticked stay off', await pg.evaluate(() => ![...window.__bootleg.extensions.running.keys()].some(k => k !== 'musicbrainz')));

await pg.reload(); await pg.waitForFunction(() => window.__bootleg && window.__bootleg.viz.packs.length > 30);
t('it is not asked again', await pg.locator('dialog.setupdlg').count() === 0);
t('the choices are still there after a restart', !(await navShown('shows')) && await pg.evaluate(() => window.__bootleg.extensions.running.has('musicbrainz')));

await pg.click('.nav[data-view="settings"]'); await pg.waitForSelector('#settingsBody .farea');
t('Settings lists Features by area', (await pg.locator('#settingsBody .farea').allTextContents()).join('|').includes('Pages') && await pg.locator('#settingsBody h3', { hasText: /^Features$/ }).count() === 1);
await row('#settingsBody', 'Visualizer').locator('input').uncheck();
t('hiding a page in Settings hides its button', !(await navShown('viz')));
await row('#settingsBody', 'MusicBrainz').locator('input[type=checkbox]').uncheck();
await pg.waitForFunction(() => !window.__bootleg.extensions.running.has('musicbrainz'));
t('turning a plugin off unloads it', await pg.evaluate(() => window.__bootleg.listProviders().every(p => p.id !== 'musicbrainz')));
await row('#settingsBody', 'Shows').locator('input').check();
t('showing a page again brings its button back', await navShown('shows'));
// the merged core features (src/features): listed with the rest, loaded from /features, unloaded when off
t('CD and Record are listed, and not offered on the web', await pg.evaluate(() => ['cd', 'capture'].every(id => { const a = window.__bootleg.extensions.availability(id); return window.__bootleg.extensions.meta(id)?.kind === 'feature' && !a.can; })));
t('the Equalizer is a core feature, listed under Listening, off at first', await pg.evaluate(() => window.__bootleg.extensions.meta('equalizer')?.kind === 'feature' && !window.__bootleg.extensions.enabled('equalizer')) && await row('#settingsBody', 'Equalizer').count() === 1);
await row('#settingsBody', 'Equalizer').locator('input[type=checkbox]').check(); await pg.waitForFunction(() => window.__bootleg.extensions.running.has('equalizer'));
await pg.click('#extNav .nav:has-text("Equalizer")');
t('turning the Equalizer on loads its page from /features', await pg.locator('[id^="view-ext-"]:not([hidden]) input[type=range]').count() >= 10);
await pg.click('.nav[data-view="settings"]'); await row('#settingsBody', 'Equalizer').locator('input[type=checkbox]').uncheck(); await pg.waitForFunction(() => !window.__bootleg.extensions.running.has('equalizer'));
t('turning it off removes its page and its button', await pg.locator('#extNav .nav:has-text("Equalizer")').count() === 0);
t('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
await browser.close(); srv.kill(); console.log(bad ? bad + ' failed' : 'all features tests pass'); process.exit(bad ? 1 : 0);
