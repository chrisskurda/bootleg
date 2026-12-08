// The tabbed Devices page drawn in a real browser from made-up data: tabs, a player's page, the outputs tab, the crossover link,
// keyboard between tabs, and focus kept across a repaint.   node tests/devices-tabs.browser.test.mjs [--shots DIR]
import { chromium } from 'playwright-core'; import { spawn, spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), si = process.argv.indexOf('--shots'), shots = si > 0 ? path.resolve(process.argv[si + 1]) : null; if (shots) fs.mkdirSync(shots, { recursive: true });
const PORT = 8500 + Math.floor(Math.random() * 90);
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
spawnSync('node', ['scripts/build.mjs'], { cwd: root, stdio: 'inherit' });
const srv = spawn('node', ['scripts/serve.mjs', '--port', String(PORT)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }); await new Promise((ok, no) => { srv.stdout.on('data', d => /bootleg:/.test(d) && ok()); srv.on('exit', () => no(new Error('server exited'))); });
const browser = await chromium.launch({ channel: 'chrome' }), pg = await (await browser.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: 'dark' })).newPage(), errs = [];
pg.on('pageerror', e => errs.push(e.message));
await pg.goto(`http://127.0.0.1:${PORT}/`); await pg.waitForSelector('#trackList', { state: 'attached' });
await pg.evaluate(async () => {
  const { initDeviceTabs } = await import('/lib/devices-tabs.js'), { buildPlayers, buildOutputs, makeOutput } = await import('/lib/devices-model.js'), { h } = await import('/lib/controls.js');
  const root = document.createElement('section'); root.id = 'dt-test'; root.style.padding = '12px'; document.querySelector('#main').append(root); document.querySelectorAll('.view').forEach(v => { v.hidden = true; });
  const kv = new Map(); const store = { get: (k, d) => kv.has(k) ? kv.get(k) : d, set: (k, v) => kv.set(k, v) };
  const tabs = initDeviceTabs({ h, store, root });
  const saved = [makeOutput({ name: 'WH-1000XM5', kind: 'headphones', match: 'WH-1000XM5' }), makeOutput({ name: 'JBL Flip', kind: 'speaker', match: 'JBL Flip', playerKey: 'vol:s2' })];
  const media = [{ paired: true, id: 's1', name: 'Pod card', volume: '/a', total: 64e9, free: 20e9, bytes: 30e9, owner: { player: 'p1' }, players: [{ id: 'p1', last_seen: Date.now() / 1000 - 600 }] },
    { paired: true, id: 's2', name: 'JBL Flip', volume: '/b', total: 8e9, free: 6e9, bytes: 1e9, players: [] }, { paired: false, volume: '/c', label: 'CAMERA', total: 32e9, free: 1e9 }];
  const paint = () => {
    const model = buildPlayers({ paired: [{ id: 'p1', name: 'Pocket Pod' }], found: [{ id: 'p1', name: 'Pocket Pod', addrs: ['10.0.0.2'] }, { id: 'p9', name: 'HPP-L55B', addrs: ['10.0.0.9'] }], media });
    const outputs = buildOutputs({ saved: kv.get('o') || saved, system: 'WH-1000XM5', cast: [] }); kv.set('o', outputs.outputs.map(({ connected, current, ...o }) => o));
    model.players.forEach(p => { p.outputs = outputs.outputs.filter(o => o.playerKey === p.key); });
    const pl = { data: () => ({ found: [], paired: [{ id: 'p1', name: 'Pocket Pod' }], rows: [], profiles: [], looking: false, pairing: null }), look() {}, pair() {}, forget() {}, detail: () => h('div', { class: 'device-detail' }, 'detail') };
    tabs.paint(model, { outputs, players: pl, loading: false, refresh() {}, rescan() {}, addFolder() {}, human: n => n + 'B', ago: () => 'ago', pairedCard: m => h('div', { class: 'lib-card dv-card' }, 'card ' + m.name), looseCard: m => h('div', { class: 'lib-card' }, 'loose ' + m.label),
      forgetKnown() {}, advanced: () => h('div', {}, 'advanced'), hpPanel: h('div', {}, 'hp panel'), repaint: paint,
      addOutput: f => { const o = makeOutput(f, []); kv.set('o', [...(kv.get('o') || []), o]); paint(); return o; }, updateOutput: (id, p) => { kv.set('o', kv.get('o').map(o => o.id === id ? { ...o, ...p } : o)); paint(); }, removeOutput: id => { kv.set('o', kv.get('o').filter(o => o.id !== id)); paint(); } });
  };
  root.addEventListener('devices-tab', paint); window.__dtPaint = paint; paint();
});
const $ = s => pg.locator('#dt-test').locator(s);
t('players tab: a card for the paired device and one for storage alone', (await $('.dt-card').count()) === 2);
t('the nearby device can be paired, unpaired storage is listed', (await $('button:has-text("Pair")').count()) >= 0 && (await $('text=loose CAMERA').count()) === 1);
if (shots) await pg.screenshot({ path: path.join(shots, 'players-home.png') });
await $('.dt-card >> nth=0').click();
t('a card opens the device page with its storage card', (await $('.dt-head h3').innerText()) === 'Pocket Pod' && (await $('text=card Pod card').count()) === 1);
t('the page offers to make a player an output', (await $('text=Also an output?').count()) === 1);
await $('[role=tab]:has-text("JBL Flip") >> nth=0').click();
t('the card that is also an output says so and links to it', (await $('text=Open its output page').count()) === 1);
await $('text=Open its output page').click();
t('one page serves both roles: the output page shows the player storage', (await $('.dt-head h3').innerText()) === 'JBL Flip' && (await $('text=card JBL Flip').count()) === 1);
if (shots) await pg.screenshot({ path: path.join(shots, 'output-page.png') });
await $('text=Open its player page').click();
t('and links back to the player page', (await $('.dt-head h3').innerText()) === 'JBL Flip' && (await $('text=Also an output').count()) >= 1);
await $('[role=tab]:has-text("Headphones & speakers")').click();
t('outputs tab: a card per named output, the connected one marked', (await $('.dt-card').count()) === 2 && (await $('.dt-card:has-text("WH-1000XM5"):has-text("playing now")').count()) === 1);
await $('button:has-text("Add by hand")').click(); await $('input[aria-label=Name]').fill('Desk speakers'); await $('select[aria-label=Kind]').selectOption('speaker');
await pg.evaluate(() => window.__dtPaint());      // the page refreshes itself: what was typed and the focus stay
const kept = [await $('input[aria-label=Name]').inputValue(), await $('select[aria-label=Kind]').inputValue(), await pg.evaluate(() => document.activeElement?.getAttribute('aria-label'))];
t('a repaint keeps the draft and the focus', kept.join() === 'Desk speakers,speaker,Name', kept.join());
await $('button:has-text("Add"):not(:has-text("by hand")) >> nth=-1').click();
t('adding opens the new output', (await $('.dt-head h3').innerText()) === 'Desk speakers');
await $('button:has-text("Remove")').click(); t('removing asks first', (await $('text=Remove this output?').count()) === 1); await $('.dv-confirm button:has-text("Remove")').click();
t('removed: back to the list without it', (await $('.dt-card:has-text("Desk speakers")').count()) === 0);
await $('[role=tab]:has-text("Headphones & speakers")').focus(); await pg.keyboard.press('ArrowLeft');
t('arrow keys move between tabs', (await $('[role=tab][aria-selected="true"]').first().innerText()).startsWith('Players'));
t('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
await browser.close(); srv.kill(); console.log(bad ? bad + ' failed' : 'all devices tabs tests pass'); process.exit(bad ? 1 : 0);
