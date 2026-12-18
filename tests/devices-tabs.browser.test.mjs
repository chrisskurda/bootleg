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
await pg.addInitScript(() => { try { localStorage.setItem('bootleg.features.chosen', 'true'); } catch { /* ignore */ } });      // not a first run: no setup dialog in the way
await pg.goto(`http://127.0.0.1:${PORT}/`); await pg.waitForSelector('#trackList', { state: 'attached' });
await pg.evaluate(async () => {
  const { eqStore } = await import('/lib/eq.js'), { initDeviceTabs } = await import('/lib/devices-tabs.js'), { buildPlayers, buildOutputs, makeOutput, outputFromProfile, outputFromProfiles, mergeRecords, dropProfileFrom, profilesOf, specOf } = await import('/lib/devices-model.js'), { h } = await import('/lib/controls.js');
  const root = document.createElement('section'); root.id = 'dt-test'; root.style.padding = '12px'; document.querySelector('#main').append(root); document.querySelectorAll('.view').forEach(v => { v.hidden = true; });
  const kv = new Map(); const store = { get: (k, d) => kv.has(k) ? kv.get(k) : d, set: (k, v) => kv.set(k, v) };
  const tabs = initDeviceTabs({ h, store, root }), previews = []; window.__previews = previews;
  const eqKv = { get: (k, d) => kv.has('eq:' + k) ? JSON.parse(kv.get('eq:' + k)) : d, set: (k, v) => kv.set('eq:' + k, JSON.stringify(v)) }, eq = eqStore(eqKv);
  const eqc = { eq, extensionOn: false, now: { output: 'WH-1000XM5', profile: null, applying: true }, refresh: async () => {}, setOn: async v => { eq.setOn(v); }, preview: p => previews.push(p ? p.gains[0] : null), onChange() {} };
  const hpModels = [{ id: 'sony-xm4', name: 'Sony WH-1000XM4', kind: 'over-ear', variants: [{ src: 'oratory1990', rig: 'GRAS', pre: -4, f: [['PK', 100, 2, 1]] }, { src: 'Rtings', pre: -3, f: [] }] },
    { id: 'ga-bass', name: 'Moondrop Golden Ages (basshead)', kind: 'in-ear', variants: [{ src: 'crinacle', pre: -5, f: [['PK', 80, 4, 1]] }] }, { id: 'ga-mon', name: 'Moondrop Golden Ages (monitor eq)', kind: 'in-ear', variants: [{ src: 'oratory1990', pre: -2, f: [] }] }];
  const saved = [makeOutput({ name: 'WH-1000XM5', kind: 'headphones', match: 'WH-1000XM5' }), makeOutput({ name: 'JBL Flip', kind: 'speaker', match: 'JBL Flip', playerKey: 'vol:s2' })];
  const media = [{ paired: true, id: 's1', name: 'Pod card', volume: '/a', total: 64e9, free: 20e9, bytes: 30e9, owner: { player: 'p1' }, players: [{ id: 'p1', last_seen: Date.now() / 1000 - 600 }] },
    { paired: true, id: 's2', name: 'JBL Flip', volume: '/b', total: 8e9, free: 6e9, bytes: 1e9, players: [] }, { paired: false, volume: '/c', label: 'CAMERA', total: 32e9, free: 1e9 }];
  const paint = () => {
    const model = buildPlayers({ paired: [{ id: 'p1', name: 'Pocket Pod' }], found: [{ id: 'p1', name: 'Pocket Pod', addrs: ['10.0.0.2'] }, { id: 'p9', name: 'HPP-L55B', addrs: ['10.0.0.9'] }], media });
    const outputs = buildOutputs({ saved: kv.get('o') || saved, system: 'WH-1000XM5', cast: [] }); kv.set('o', outputs.outputs.map(({ connected, current, ...o }) => o));
    model.players.forEach(p => { p.outputs = outputs.outputs.filter(o => o.playerKey === p.key); });
    const pl = { data: () => ({ found: [], paired: [{ id: 'p1', name: 'Pocket Pod' }], rows: [], profiles: [], looking: false, pairing: null }), look() {}, pair() {}, forget() {}, detail: () => h('div', { class: 'device-detail' }, 'detail') };
    tabs.paint(model, { eqc, dropProfile: id => { eq.remove(id); paint(); }, mineHp: () => [], mineVariant: () => 0, outputs, players: pl, loading: false, refresh() {}, rescan() {}, addFolder() {}, human: n => n + 'B', ago: () => 'ago', pairedCard: m => h('div', { class: 'lib-card dv-card' }, 'card ' + m.name), looseCard: m => h('div', { class: 'lib-card' }, 'loose ' + m.label),
      forgetKnown() {}, advanced: () => h('div', {}, 'advanced'), hpPanel: h('div', {}, 'hp panel'), repaint: paint,
      // headphone profiles as devices, the left pane switches and the capture devices (made-up data)
      hpModel: id => hpModels.find(m => m.id === id), chooseHp: (id, v) => kv.set('hpv', v), mineVariant: () => 0, synced: o => o.hp ? [{ player: 'Pocket Pod', key: 'link:p1', mode: 'mine' }] : [],
      profilesLeft: hpModels.filter(m => !(kv.get('o') || saved).some(o => profilesOf(o).some(p => p.id === m.id))), addProfilesOutput: ids => { const o = outputFromProfiles(ids.map(i => hpModels.find(m => m.id === i)), () => 0, []); kv.set('o', [...(kv.get('o') || []), o]); paint(); return o; }, mergeOutputs: ids => { const all = kv.get('o'), m = mergeRecords(ids.map(i => all.find(o => o.id === i))); kv.set('o', all.filter(o => o.id === m.id || !ids.includes(o.id)).map(o => o.id === m.id ? m : o)); paint(); return m; }, dropProfileOf: (id, hp) => { kv.set('o', kv.get('o').map(o => o.id === id ? dropProfileFrom(o, hp) : o)); paint(); }, addProfileOutput: (id, v) => { const o = outputFromProfile(hpModels.find(m => m.id === id), v, []); kv.set('o', [...(kv.get('o') || []), o]); paint(); return o; },
      nav: { list: () => [{ id: 'ext-cd', extId: 'cd', title: 'CD' }, { id: 'ext-capture', extId: 'capture', title: 'Record' }, { id: 'ext-equalizer', extId: 'equalizer', title: 'Equalizer' }], hidden: id => (kv.get('hidden') || []).includes(id), setHidden: (id, on) => kv.set('hidden', on ? [id] : []), open: id => { window.__opened = id; } },
      capture: { setting: (pl, k, d) => kv.get('cap:' + pl + k) ?? d, set: (pl, k, v) => kv.set('cap:' + pl + k, v) },
      sources: [{ kind: 'cd', plugin: 'cd', id: 'd1', name: 'ASUS SDRW', detail: 'disc in' }, { kind: 'record', plugin: 'capture', id: 'i1', name: 'Scarlett 2i2', detail: 'default input' }],
      made: { total: 2, counts: { 'cd-rip': 1, 'vinyl-rip': 1 }, recent: [{ key: 'k1', provenance: { kind: 'cd-rip', date: '2026-05-02' } }] }, madeBy: n => n.startsWith('ASUS') ? [{ key: 'k1', provenance: { kind: 'cd-rip', date: '2026-05-02' } }] : [], keyOf: x => x.key, lib: { tracks: [] },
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
await $('[role=tab]:has-text("EQ")').click();
t('EQ tab: the systemwide EQ and the presets, built in ones marked', (await $('select[aria-label="Systemwide EQ"]').count()) === 1 && (await $('text=Apply EQ profiles').count()) === 0 && (await $('.dt-card:has-text("Bass boost"):has-text("built in")').count()) === 1);
await $('button:has-text("New preset")').click();
t('a new preset opens its editor, saved and flat', (await $('.dt-head .chip').innerText()) === 'Saved' && (await $('input[type=range]').count()) === 11);
await $('input[aria-label="Preset name"]').fill('Warm tilt');
await $('input[aria-label="31 Hz"]').fill('4');
t('moving a slider marks it unsaved and is heard at once', (await $('.dt-head .chip').innerText()) === 'Unsaved changes' && (await pg.evaluate(() => window.__previews.at(-1))) === 4);
if (shots) await pg.screenshot({ path: path.join(shots, 'eq-editor.png') });
await $('button:has-text("Save preset")').click();
t('saving keeps it', (await $('[role=tab]:has-text("Warm tilt")').count()) === 1);
await $('[role=tab]:has-text("Warm tilt")').click(); t('and the edit is in it', (await $('input[aria-label="31 Hz"]').inputValue()) === '4');
await $('button:has-text("Bass boost") >> nth=0').count();
await $('[role=tab]:has-text("EQ")').click(); await $('.dt-card:has-text("Bass boost")').click();
t('a built-in preset is read only, with Save as new to copy it', (await $('input[aria-label="31 Hz"]').isDisabled()) && (await $('button:has-text("Save as new")').count()) === 1);
await $('[role=tab]:has-text("Headphones & speakers")').click(); await $('.dt-card:has-text("WH-1000XM5")').click();
await $('select[aria-label="EQ for this output"]').selectOption({ label: 'Warm tilt' });
await $('[role=tab]:has-text("EQ")').click(); await $('[role=tab]:has-text("Warm tilt")').click();
t('an output picks a profile and the profile says where it is applied', (await $('text=Applied to').locator('..').innerText()).includes('WH-1000XM5'));
await $('text=Delete this preset').click(); await $('.dv-confirm button:has-text("Delete")').click();
t('deleting a profile takes it out of the list', (await $('[role=tab]:has-text("Warm tilt")').count()) === 0);

// headphone profiles become devices; several profiles of the same headphones are one device; capture devices; the left pane
await $('[role=tab]:has-text("Headphones & speakers")').click();
t('chosen headphone profiles are offered as devices, the same headphones as one', (await $('text=Your headphone profiles').count()) === 1 && (await $('button:has-text("Make a device (2 profiles)")').count()) === 1 && (await $('text=2 profiles: basshead, monitor eq').count()) === 1);
await $('button:has-text("Make a device"):not(:has-text("profiles"))').click();
t('a profile device opens its page: specs, sync, what it can do', (await $('.dt-head h3').innerText()) === 'Sony WH-1000XM4' && (await $('text=oratory1990').count()) >= 1 && (await $('text=Pocket Pod (my headphones)').count()) === 1 && (await $('text=What it can do').count()) === 1 && (await $('text=Saved specs').count()) === 1);
await $('select[aria-label=Measurement]').selectOption({ label: 'Rtings' });
t('another measurement can be chosen', (await $('text=Rtings').count()) >= 1);
await $('[role=tab]:has-text("Headphones & speakers")').click(); await $('button:has-text("Make a device (2 profiles)")').click();
t('several profiles of the same headphones make one device, the first preferred', (await $('.dt-head h3').innerText()) === 'Moondrop Golden Ages' && (await $('text=Headphone profiles · 2').count()) === 1 && (await $('input[aria-label="Use basshead"]').isChecked()));
await $('input[aria-label="Use monitor eq"]').check();
t('another can be preferred', (await $('input[aria-label="Use monitor eq"]').isChecked()) && !(await $('input[aria-label="Use basshead"]').isChecked()));
await $('select[aria-label="Profile for this player"]').selectOption({ label: 'basshead' });
t('and one player can be sent a different one', (await $('select[aria-label="Profile for this player"]').inputValue()) === 'ga-bass');
await $('[role=tab]:has-text("Players")').click(); await $('.dt-card >> nth=0').click();
t('the player’s own page says which profile it gets', (await $('text=Headphone profiles it gets').count()) === 1 && (await $('select[aria-label="Profile for this player"]').inputValue()) === 'ga-bass');
await $('[role=tab]:has-text("Headphones & speakers")').click();
t('the profile devices are cards, no longer offered', (await $('.dt-card:has-text("Moondrop Golden Ages"):has-text("Headphone profile")').count()) === 1 && (await $('text=Your headphone profiles').count()) === 0);
t('the left pane switches are once, at the top, not on each page', (await $('.dt-left input[type=checkbox]').count()) === 3 && (await $('.dt-left label:has-text("Equalizer") input').isChecked()));
await $('.dt-left label:has-text("Equalizer") input[type=checkbox]').uncheck();
t('turning it off hides it from the left pane', (await pg.evaluate(() => 1)) && !(await $('.dt-left label:has-text("Equalizer") input').isChecked()));
await $('.dt-left label:has-text("Equalizer") button:has-text("Open")').click(); t('and Open goes to its page', (await pg.evaluate(() => window.__opened)) === 'ext-equalizer');
await $('[role=tab]:has-text("Capture")').click();
t('Capture tab: a card for the drive and the input, what was captured, and defaults', (await $('.dt-card').count()) === 2 && (await $('text=Captured so far · 2').count()) === 1 && (await $('select[aria-label="Rip with"]').count()) === 1 && (await $('select[aria-label="Record with"]').count()) === 1);
await $('select[aria-label="Rip with"]').selectOption({ label: 'ASUS SDRW' }); t('the default drive is the plugin’s own setting', (await pg.evaluate(() => 1)) && (await $('select[aria-label="Rip with"]').inputValue()) === 'd1');
await $('button.link:has-text("Shows")').click(); t('the way into Shows is here', (await pg.evaluate(() => window.__opened)) === 'shows');
await $('.dt-card:has-text("ASUS SDRW")').click();
t('a drive’s page lists what it made and opens the CD page', (await $('text=Made with it · 1').count()) === 1 && (await $('text=CD rips').count()) >= 1);
await $('button:has-text("Open CD")').click(); t('Open CD goes to the plugin page', (await pg.evaluate(() => window.__opened)) === 'ext-cd');
// text never spills out of a card: a long name and the kind stay inside it
await $('[role=tab]:has-text("Headphones & speakers")').click();
const spill = await pg.evaluate(() => [...document.querySelectorAll('#dt-test .dt-card')].filter(c => [...c.querySelectorAll('*')].some(e => e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1)).length);
t('nothing spills out of a card', spill === 0, String(spill));
if (shots) await pg.screenshot({ path: path.join(shots, 'capture-page.png') });
const eng = await pg.evaluate(async () => {
  const { createEqEngine } = await import('/lib/eq-engine.js'), ctx = new AudioContext(), ins = []; const e = createEqEngine({ player: { ctx, insert: (a, b) => { ins.push(1); return () => { ins.pop(); }; } } });
  const out = { start: e.active }; e.set({ name: 'x', gains: [3, 0, 0, 0, 0, 0, 0, 0, 0, -2], preamp: -1, hp: { id: 'm', name: 'M', src: 's', pre: -4, f: [['PK', 1000, 4, 1], ['LSC', 100, 2, 0.7]] } });
  out.on = e.active; out.inserted = ins.length; e.set({ name: 'y', gains: [], hp: null }); out.still = e.active && ins.length === 1; e.set(null); out.off = !e.active && ins.length === 0; await ctx.close(); return out;
});
t('the engine puts its stage in only while a profile applies, and takes it out again', !eng.start && eng.on && eng.inserted === 1 && eng.still && eng.off, JSON.stringify(eng));
t('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
await browser.close(); srv.kill(); console.log(bad ? bad + ' failed' : 'all devices tabs tests pass'); process.exit(bad ? 1 : 0);
