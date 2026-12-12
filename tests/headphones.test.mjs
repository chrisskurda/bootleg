// Headphone EQ profiles: the vendored copy is intact, names match the shared cases, the filters behave, and the documents
// sent to devices have the right size and shape. The cases are bootleg-pod's (contracts/audio/headphone_match_cases.json).
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import assert from 'node:assert/strict'; import { fileURLToPath } from 'node:url';
import { customModel, customModels } from '../src/lib/eq.js';
import { detect, score, coeffs, magnitude, peakDb, vendorOf, search, selectionDoc, docBytes, cleanDevice } from '../src/lib/headphones.js';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../vendor/bootleg-headphones');
let n = 0; const ok = (name, f) => { f(); n++; };

ok('the vendored files match their hashes', () => {
  const src = JSON.parse(fs.readFileSync(path.join(dir, 'SOURCE.json'), 'utf8'));
  for (const [f, h] of Object.entries(src.files)) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex'), h, `${f} was edited here: change it in bootleg-pod and run scripts/vendor-ui.mjs`);
});
const cat = JSON.parse(fs.readFileSync(path.join(dir, 'headphones.json'), 'utf8'));
ok('the catalog is format 1 with unique ids and usable filters', () => {
  assert.equal(cat.format, 'bootleg-headphone-eq'); assert.equal(cat.version, 1); assert.ok(cat.models.length > 5000);
  assert.equal(new Set(cat.models.map(m => m.id)).size, cat.models.length);
  for (const m of cat.models) for (const v of m.variants) { assert.ok(v.pre <= 0 && v.f.length, m.id); for (const f of v.f) assert.ok(coeffs(f, 48000), `${m.id} ${f[0]}`); }
});
ok('names match the shared cases', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(dir, 'headphone_match_cases.json'), 'utf8')), models = cases.catalog.map(name => ({ name }));
  for (const c of cases.cases) {
    const r = detect(c.device, models);
    assert.equal(r.auto?.name ?? null, c.auto, `auto for ${c.device}`);
    if (c.suggest) assert.deepEqual(r.suggest.map(m => m.name).sort(), [...c.suggest].sort(), `suggestions for ${c.device}`);
  }
});
ok('the shipped catalog finds common headphones by their output names', () => {
  assert.equal(detect('Chris’s Sennheiser HD 600', cat.models).auto?.name, 'Sennheiser HD 600');
  assert.equal(detect('WH-1000XM4', cat.models).auto?.name, 'Sony WH-1000XM4');
  assert.equal(detect('MacBook Pro Speakers', cat.models).auto, null);
  assert.equal(cleanDevice('Chris’s AirPods Pro (Hands-Free)'), 'airpodspro'); assert.equal(score('AirPods Pro', 'Apple AirPods Pro'), 1);
});
ok('search ignores spaces and punctuation; vendors group by their first word', () => {
  assert.ok(search(cat.models, 'wh1000xm4').some(m => m.name === 'Sony WH-1000XM4'));
  assert.deepEqual(search(cat.models, '  '), []);
  assert.equal(vendorOf('64 Audio U12t'), '64 Audio'); assert.equal(vendorOf('Sennheiser HD 600'), 'Sennheiser');
});
ok('the filters match the pod: the HD 600 profile lifts the bass, trims the treble, and its preamp leaves headroom', () => {
  const hd = cat.models.find(m => m.id === 'sennheiser-hd-600').variants[0], rate = 48000, cs = hd.f.map(f => coeffs(f, rate));
  const db = f => 20 * Math.log10(cs.reduce((p, c) => p * magnitude(c, f, rate), 1));
  assert.ok(db(50) - db(1000) > 3, `${db(50)} vs ${db(1000)}`); assert.ok(db(1000) - db(15000) > 1.5);
  assert.ok(Math.abs(peakDb(hd.f, rate) + hd.pre) < 1, `AutoEq's preamp ${hd.pre} offsets the peak ${peakDb(hd.f, rate)}`);
  assert.equal(coeffs(['XX', 1000, 3, 1], rate), null);
});
ok('a device is sent what was chosen: nothing, the whole list, or only mine with the variant picked', () => {
  assert.equal(selectionDoc(cat, 'off'), null);
  const mine = selectionDoc(cat, 'mine', { ids: ['sennheiser-hd-600', 'sony-wh-1000xm4'], variants: { 'sony-wh-1000xm4': 1 } });
  assert.equal(mine.selection, 'chosen'); assert.equal(mine.models.length, 2);
  const sony = mine.models.find(m => m.id === 'sony-wh-1000xm4'); assert.equal(sony.variants.length, 1); assert.equal(sony.variants[0].src, cat.models.find(m => m.id === sony.id).variants[1].src);
  const all = selectionDoc(cat, 'all'); assert.equal(all.models.length, cat.models.length); assert.ok(all.models.every(m => m.variants.length === 1));
  assert.ok(docBytes(all) < 3 << 20, `the whole list is ${docBytes(all)} bytes: a player refuses over 3 MiB`);
});
ok('your own EQ profiles go to a player as custom models, with any headphone correction in front', () => {
  assert.equal(customModel({ name: 'Flat', gains: [] }), null, 'a profile that does nothing is not sent');
  const m = customModel({ id: 'p-my-eq', name: 'My EQ', preamp: -2, gains: [3, 0, 0, 0, 0, 0, 0, 0, 0, -4], hp: { id: 'x', name: 'X', src: 'oratory1990', pre: -3, f: [['PK', 100, 2, 1]] } });
  assert.equal(m.id, 'custom-my-eq'); assert.equal(m.custom, true); assert.equal(m.kind, 'custom');
  const v = m.variants[0]; assert.equal(v.pre, -5); assert.deepEqual(v.f[0], ['PK', 100, 2, 1]); assert.equal(v.f.length, 3); assert.deepEqual(v.f[1].slice(0, 3), ['LSC', 31, 3]); assert.deepEqual(v.f[2].slice(0, 3), ['HSC', 16000, -4]);
  assert.equal(customModel({ name: 'Loud', preamp: 5, gains: [1] }).variants[0].pre, 0, 'the preamp is never above 0 (format §2)');
  const doc = selectionDoc(cat, 'mine', { ids: [], variants: {} }, customModels([{ id: 'p-a', name: 'A', gains: [1] }]));
  assert.equal(doc.models.length, 1); assert.equal(doc.models[0].custom, true);
});
console.log(`headphones: ${n} groups passed`);
