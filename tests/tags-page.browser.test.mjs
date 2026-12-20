// The Tags page in a real browser: tags from every kind of source in one place, find by them, build a playlist, tag in bulk,
// find more like one.   node tests/tags-page.browser.test.mjs
import { chromium } from 'playwright-core'; import { spawn, spawnSync } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = 8800 + Math.floor(Math.random() * 90), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bootleg-tags-')), lib = path.join(tmp, 'Library');
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const ff = (...a) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]); if (r.status) throw new Error(r.stderr.toString()); };
spawnSync('node', ['scripts/build.mjs'], { cwd: root, stdio: 'inherit' });
fs.mkdirSync(path.join(lib, 'Mixed'), { recursive: true });
const song = (name, freq, meta) => ff('-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=2`, '-c:a', 'flac', ...Object.entries(meta).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), path.join(lib, 'Mixed', name));
song('01 So What.flac', 220, { title: 'So What', artist: 'Miles Davis', album: 'Kind of Blue', genre: 'Jazz' });
song('02 Round Midnight.flac', 247, { title: 'Round Midnight', artist: 'Thelonious Monk', album: 'Genius', genre: 'Jazz' });
song('03 Hyperdrive.flac', 330, { title: 'Hyperdrive', artist: 'Someone', album: 'Fast', genre: 'Drum & Bass' });
song('04 Plain.flac', 440, { title: 'Plain Song', artist: 'Nobody', album: 'Bare' });
spawnSync('node', [path.join(root, 'vendor/bootleg-vizualizer/tests/make-fixture.mjs'), path.join(lib, 'Renders/fixture-render')], { stdio: 'ignore' });

const srv = spawn('node', ['scripts/serve.mjs', '--port', String(PORT)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }); await new Promise((ok, no) => { srv.stdout.on('data', d => /bootleg:/.test(d) && ok()); srv.on('exit', () => no(new Error('server exited'))); });
const browser = await chromium.launch({ channel: 'chrome' }), pg = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage(), errs = [];
await pg.addInitScript(() => { try { localStorage.setItem('bootleg.features.chosen', 'true'); } catch { /* ignore */ } });
pg.on('pageerror', e => errs.push(e.message));
const finish = async () => { try { await browser.close(); } catch { /* closed */ } srv.kill(); fs.rmSync(tmp, { recursive: true, force: true }); console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0); };
const rows = () => pg.locator('#view-tags .tagrow .tagtitle').evaluateAll(es => es.map(e => e.firstChild.textContent));
const settle = () => pg.waitForTimeout(450);
try {
  await pg.goto(`http://127.0.0.1:${PORT}/`); await pg.waitForFunction(() => window.__bootleg && window.__bootleg.viz.packs.length > 30);
  await pg.setInputFiles('#folderIn', lib); await pg.waitForFunction(() => window.__bootleg.lib.tracks.length === 4 && window.__bootleg.lib.renders.length === 1 && window.__bootleg.lib.tracks.every(x => x.tagged), null, { timeout: 20000 });
  // the stem set says its tags the way a server's manifest does; the vocabulary is what a stem server would serve
  await pg.evaluate(async () => {
    const { Vocabulary } = await import('/lib/taxonomy.js'), b = window.__bootleg;
    b.lib.renders[0].manifest = { ...(b.lib.renders[0].manifest || {}), tags: ['liquid', 'dnb', 'electronic', 'uplifting'] };
    b.tagVocab.vocab = new Vocabulary({ tags: { electronic: { facet: 'genre' }, dnb: { facet: 'genre', aliases: ['drum and bass', 'drum & bass'], implies: ['electronic'] }, liquid: { facet: 'style', implies: ['dnb'] }, jazz: { facet: 'genre' }, uplifting: { facet: 'mood' } } });
    b.tagVocab.at = Date.now(); b.lib._changed();
  });
  await pg.click('.nav[data-view="tags"]'); await pg.waitForSelector('#view-tags .tagrow'); await settle();
  t('the page lists every recording: tracks and the stem set', (await rows()).length === 5, (await rows()).join('|'));
  const chips = await pg.locator('#view-tags .tagside .tagpick').allTextContents();
  t('the facets list tags from every source, with counts', chips.some(c => /^dnb\s+2/.test(c)) && chips.some(c => /^jazz\s+2/.test(c)) && chips.some(c => /^liquid\s+1/.test(c)) && chips.some(c => /^electronic\s+2/.test(c)), chips.join('|'));
  t('"Drum & Bass" in a file and "dnb" in a manifest are one tag', chips.filter(c => /^dnb/.test(c)).length === 1 && !chips.some(c => /drum-and-bass/.test(c)));

  await pg.locator('#view-tags .tagside .tagpick', { hasText: /^dnb/ }).click(); await settle();
  t('requiring dnb finds the ripped track and the composed song', (await rows()).sort().join('|') === 'Hyperdrive|fixture_render', (await rows()).join('|'));
  await pg.locator('#view-tags .tagside .tagpick', { hasText: /liquid/ }).click(); await pg.locator('#view-tags .tagside .tagpick', { hasText: /liquid/ }).click(); await settle();
  t('a second click leaves a tag out', (await rows()).join('|') === 'Hyperdrive', (await rows()).join('|'));
  await pg.locator('#view-tags .tagmainpane .chips .tagpick', { hasText: 'Clear' }).click().catch(() => pg.locator('#view-tags .chips button', { hasText: 'Clear' }).click()); await settle();
  t('clearing brings everything back', (await rows()).length === 5);
  await pg.fill('#view-tags .tagtop input', 'monk'); await settle();
  t('words narrow by title, artist and album', (await rows()).join('|') === 'Round Midnight');
  await pg.fill('#view-tags .tagtop input', ''); await settle();

  // build a playlist from a find
  await pg.locator('#view-tags .tagside .tagpick', { hasText: /^jazz/ }).click(); await settle();
  await pg.fill('#view-tags .tagbar input[placeholder="Playlist name"]', 'Jazz night'); await pg.click('#view-tags .tagbar >> text=Save as playlist'); await settle();
  const pls = await pg.evaluate(() => window.__bootleg.notes.store.playlists().then(p => p.map(x => ({ name: x.name, n: x.items.length }))));
  t('the result is saved as a playlist', pls.length === 1 && pls[0].name === 'Jazz night' && pls[0].n === 2, JSON.stringify(pls));

  // tag in bulk
  await pg.locator('#view-tags .tagrow input[type=checkbox]').first().check(); await pg.fill('#view-tags .tagbar input.tagin[list]', 'favorite'); await pg.click('#view-tags .tagbar >> text=Tag selected'); await settle();
  const mine = await pg.evaluate(async () => (await window.__bootleg.notes.store.allTags()).map(x => x[0]));
  t('tagging the selected recording adds your tag', mine.includes('favorite'), mine.join());
  await pg.locator('#view-tags .tagside .tagpick', { hasText: /jazz/ }).click(); await pg.locator('#view-tags .tagside .tagpick', { hasText: /jazz/ }).click(); await settle();   // out → off (it was required)
  const mineChip = await pg.locator('#view-tags .tagside .tagpick', { hasText: /^favorite/ }).count();
  t('your tag shows up with the others (Mine)', mineChip === 1);

  // more like this
  await pg.click('#view-tags .tagrow:has-text("fixture_render") button[title="Music like this"]'); await settle();
  t('"more like this" ranks what shares tags, and nothing else', (await rows()).join('|') === 'Hyperdrive' && await pg.locator('#view-tags .tagnote').count() === 1, (await rows()).join('|'));
  await pg.click('#view-tags .tagnote button'); await settle();
  t('and goes back to the search', await pg.locator('#view-tags .tagnote').count() === 0 && (await rows()).length >= 4);

  // the page can be hidden like the others
  await pg.evaluate(() => window.__bootleg.show('tracks')); await pg.waitForTimeout(100);
  t('leaving the page stops its work', await pg.locator('#view-tags').isHidden());
  t('no errors on the page', errs.length === 0, errs.join(' | '));
} catch (e) { bad++; console.log('FAIL  ' + (e.stack || e)); }
await finish();
