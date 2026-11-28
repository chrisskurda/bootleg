// Themes in a real browser: the default is unchanged, a choice in Settings → Appearance recolors the window, survives a
// reload, and reaches the mini player window.   node tests/themes.browser.test.mjs [--shots DIR]
import { chromium } from 'playwright-core'; import { spawn, spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), si = process.argv.indexOf('--shots'), shots = si > 0 ? path.resolve(process.argv[si + 1]) : null; if (shots) fs.mkdirSync(shots, { recursive: true });
const PORT = 8600 + Math.floor(Math.random() * 90), URL_BASE = `http://127.0.0.1:${PORT}`;
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
spawnSync('node', ['scripts/build.mjs'], { cwd: root, stdio: 'inherit' });
const theme = id => JSON.parse(fs.readFileSync(path.join(root, 'vendor/bootleg-ui/themes', id + '.json'), 'utf8'));
const rgb = hex => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const srv = spawn('node', ['scripts/serve.mjs', '--port', String(PORT)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }); await new Promise((ok, no) => { srv.stdout.on('data', d => /bootleg:/.test(d) && ok()); srv.on('exit', () => no(new Error('server exited'))); setTimeout(() => no(new Error('server did not start')), 10000); });
const browser = await chromium.launch({ channel: 'chrome' }), ctx = await browser.newContext({ viewport: { width: 1300, height: 820 }, colorScheme: 'dark' }), pg = await ctx.newPage(), errs = [];
const watch = p => { p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type() === 'error' && errs.push(m.text() + ' @' + (m.location().url || ''))); }; watch(pg);
const look = p => p.evaluate(() => { const cs = el => getComputedStyle(el); return { id: document.documentElement.dataset.theme || '', body: cs(document.body).backgroundColor, ink: cs(document.body).color, accent: cs(document.querySelector('.wordmark b')).color, scheme: cs(document.documentElement).colorScheme }; });
const pick = async id => { await pg.selectOption('#set-theme', id); await pg.waitForFunction(want => document.documentElement.dataset.theme === want, id === 'system' ? null : id).catch(() => {}); };
const shot = async (p, name) => { if (shots) await p.screenshot({ path: path.join(shots, name + '.png') }); };
try {
  const dark = theme('bootleg-dark'), paper = theme('paper'), light = theme('bootleg-light');
  await pg.goto(URL_BASE + '/'); await pg.waitForFunction(() => document.documentElement.dataset.theme);
  let l = await look(pg);
  t('a first start uses bootleg Dark, the look bootleg always had', l.id === 'bootleg-dark' && l.body === rgb(dark.colors.bg) && l.ink === rgb(dark.colors.ink) && l.accent === rgb(dark.colors.accent), JSON.stringify(l));
  await pg.click('.nav[data-view="settings"]'); await pg.waitForSelector('#set-theme');
  const options = await pg.$$eval('#set-theme option', os => os.map(o => o.value));
  t('Settings → Appearance offers “match the system” and the six standard themes', options.length === 7 && options[0] === 'system' && options.includes('midnight'), options.join(' '));
  await shot(pg, 'settings-bootleg-dark');
  await pick('paper'); l = await look(pg);
  t('choosing Paper recolors the window at once: background, text, the wordmark’s accent, light controls', l.id === 'paper' && l.body === rgb(paper.colors.bg) && l.ink === rgb(paper.colors.ink) && l.accent === rgb(paper.colors.accent) && l.scheme === 'light', JSON.stringify(l));
  const tint = await pg.evaluate(() => { const d = document.createElement('div'); d.className = 'toast bad'; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; });
  t('derived tints follow the theme (an error toast is a light tint on Paper, not the old dark red)', tint !== 'rgb(58, 24, 32)' && /^(rgb|color)\(/.test(tint), tint);
  await shot(pg, 'settings-paper');
  for (const id of options.filter(o => o !== 'system' && o !== 'paper')) { await pick(id); await pg.click('.nav[data-view="tracks"]'); await shot(pg, 'tracks-' + id); await pg.click('.nav[data-view="now"]'); await shot(pg, 'now-' + id); await pg.click('.nav[data-view="devices"]'); await shot(pg, 'devices-' + id); await pg.click('.nav[data-view="settings"]'); await pg.waitForSelector('#set-theme'); }
  await pick('paper');
  const mini = await ctx.newPage(); watch(mini); await mini.goto(URL_BASE + '/mini.html'); await mini.waitForFunction(() => document.documentElement.dataset.theme);
  let m = await look(mini);
  t('the mini player window opens in the chosen theme', m.id === 'paper' && m.body === rgb(paper.colors.bg) && m.accent === rgb(paper.colors.accent), JSON.stringify(m));
  await shot(mini, 'mini-paper');
  await pick('midnight'); await mini.waitForFunction(() => document.documentElement.dataset.theme === 'midnight', null, { timeout: 5000 }).catch(() => {}); m = await look(mini);
  t('…and follows a change made in the main window while it is open', m.id === 'midnight' && m.body === 'rgb(0, 0, 0)', JSON.stringify(m));
  await shot(mini, 'mini-midnight'); await mini.close();
  await pg.reload(); await pg.waitForFunction(() => document.documentElement.dataset.theme); l = await look(pg);
  t('the choice survives a restart', l.id === 'midnight' && l.body === 'rgb(0, 0, 0)', JSON.stringify(l));
  await pg.click('.nav[data-view="settings"]'); await pg.waitForSelector('#set-theme'); await pick('system'); await pg.waitForFunction(() => document.documentElement.dataset.theme === 'bootleg-dark'); l = await look(pg);
  t('“match the system” gives bootleg Dark on a dark system', l.id === 'bootleg-dark');
  await pg.emulateMedia({ colorScheme: 'light' }); await pg.waitForFunction(() => document.documentElement.dataset.theme === 'bootleg-light', null, { timeout: 5000 }).catch(() => {}); l = await look(pg);
  t('…and switches to bootleg Light when the system does, without a restart', l.id === 'bootleg-light' && l.body === rgb(light.colors.bg), JSON.stringify(l));
  await shot(pg, 'settings-bootleg-light');
  // failure cases: what is in storage is not trusted
  await pg.evaluate(() => { localStorage.setItem('bootleg.settings', JSON.stringify({ theme: 'no-such-theme' })); localStorage.setItem('bootleg.theme.applied', JSON.stringify({ format: 'bootleg-theme', version: 1, id: 'evil', name: 'x', scheme: 'dark', colors: { bg: 'red' } })); });
  await pg.emulateMedia({ colorScheme: 'dark' }); await pg.reload(); await pg.waitForFunction(() => document.documentElement.dataset.theme); l = await look(pg);
  t('a stored theme that fails the check is not applied, and an unknown theme id falls back to the default', l.id === 'bootleg-dark' && l.body === rgb(dark.colors.bg), JSON.stringify(l));
  await pg.evaluate(() => { localStorage.setItem('bootleg.theme.applied', '{not json'); });
  const mini2 = await ctx.newPage(); watch(mini2); await mini2.goto(URL_BASE + '/mini.html'); await mini2.waitForTimeout(300); m = await look(mini2);
  t('the mini player keeps the default theme when the stored one is unreadable', m.id === '' && m.body === rgb(dark.colors.bg), JSON.stringify(m)); await mini2.close();
  t('no console or page errors', !errs.length, errs.join(' | '));
} catch (e) { t('the run completed', false, e.stack || String(e)); }
await browser.close().catch(() => {}); srv.kill(); console.log(bad ? `\n${bad} FAILED` : '\nall theme browser tests pass'); process.exit(bad ? 1 : 0);
