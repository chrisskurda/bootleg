// Resume position: the shared cases, the store (newer place wins, never moves `updated`), the outbox event, and the keeper
// following a fake player. The cases are bootleg-pod's (vendor/bootleg-listening/resume_cases.json).
import fs from 'node:fs'; import crypto from 'node:crypto'; import assert from 'node:assert/strict';
import { resumePoint, startAt, newerResume, ResumeKeeper, MIN_LENGTH, MIN_AT, END_LEEWAY } from '../src/lib/resume.js';
import { NotesStore, MemoryBackend } from '../src/lib/notes.js';
import { mergeOutbox } from '../src/lib/devices.js';
const dir = new URL('../vendor/bootleg-listening/', import.meta.url), bytes = fs.readFileSync(new URL('resume_cases.json', dir)), cases = JSON.parse(bytes);
const src = JSON.parse(fs.readFileSync(new URL('SOURCE.json', dir)));
let n = 0; const ok = async (name, f) => { try { await f(); n++; } catch (e) { console.error('FAIL ' + name); throw e; } };

await ok('the vendored cases match their hash', () => assert.equal('sha256:' + crypto.createHash('sha256').update(bytes).digest('hex'), src.files['resume_cases.json']));
await ok('the constants are the ones the cases state', () => assert.deepEqual([MIN_LENGTH, MIN_AT, END_LEEWAY], [cases.constants.min_length, cases.constants.min_at, cases.constants.end_leeway]));
await ok('what to keep when leaving a recording', () => { for (const c of cases.point) assert.equal(resumePoint(c.pos, c.dur), c.keep, c.name); });
await ok('where to start a recording', () => { for (const c of cases.start) assert.equal(startAt(c.kept, c.dur), c.at, c.name); });
await ok('which of two places is newer', () => { for (const c of cases.newer) assert.equal(newerResume(c.a, c.b), c.wins === 'a' ? c.a : c.b, c.name); });

const fresh = () => new NotesStore(new MemoryBackend());
await ok('the place is kept per recording and an older write does not replace a newer one', async () => {
  const s = fresh(); await s.setRating('k', 4); const upd = (await s.get('k')).updated;
  await s.setResume('k', { at: 900, dur: 3600, ts: 100, player: 'desk' });
  await s.setResume('k', { at: 100, dur: 3600, ts: 50, player: 'pod' });
  const r = await s.get('k'); assert.equal(r.resume.at, 900); assert.equal(r.updated, upd, 'a place is not an edit');
  await s.setResume('k', { at: 0, dur: 3600, ts: 200, player: 'desk' }); assert.equal((await s.get('k')).resume.at, 0);
  assert.equal((await s.export()).tracks.find(t => t.key === 'k').resume.ts, 200, 'it travels in the notes file');
});
await ok('a place alone makes the record exportable and merges by time, not by which record is newer', async () => {
  const a = fresh(); await a.setResume('k', { at: 700, dur: 3600, ts: 300, player: 'a' });
  const b = fresh(); await b.setRating('k', 5); await b.setResume('k', { at: 100, dur: 3600, ts: 100, player: 'b' });
  await b.import(await a.export()); assert.equal((await b.get('k')).resume.at, 700); assert.equal((await b.get('k')).rating, 5);
  const c = fresh(); await c.setResume('k', { at: 50, dur: 3600, ts: 10, player: 'c' }); await c.import(await b.export()); assert.equal((await c.get('k')).resume.at, 700);
});
await ok('a player\'s resume event is merged by its time, and held when unusable', async () => {
  const s = fresh(), held = [], history = { hold: async (e) => held.push(...e), record: async () => {} };
  const r = await mergeOutbox(s, [{ file: 'outbox/pod-1-1.jsonl', events: [{ ts: 500, track: 'k', type: 'resume', at: 1500, dur: 3600 }, { ts: 400, track: 'k', type: 'resume', at: 20, dur: 3600 }, { ts: 600, track: 'k', type: 'resume', at: 'x' }, { ts: 700, track: 'k', type: 'resume', at: null }] }], { history });
  assert.equal((await s.get('k')).resume.at, 1500); assert.equal(r.resumes, 2, "both are newer than what was held, in time order"); assert.equal(held.length, 2, 'a non-number place is held, not taken for a clear');
});

// ---- the keeper, following a fake player on a fake clock
const fake = (items) => { const p = Object.assign(new EventTarget(), { item: null, playing: false, video: false, t: 0, d: 0, pos() { return this.t; }, dur() { return this.d; }, seek(x) { this.t = x; }, play(it) { this.item = it; this.d = it.duration; this.t = 0; this.playing = true; this.dispatchEvent(new Event('change')); } }); return p; };
const settle = () => new Promise(r => setTimeout(r, 20));
await ok('the keeper writes the place, starts a recording where it was left, and clears it at the end', async () => {
  let clock = 1000; const store = fresh(), player = fake(), item = { id: 'mix', duration: 3600 };
  const keeper = new ResumeKeeper({ player, store, keyOf: i => i.id, deviceId: async () => 'desk', now: () => clock });
  player.play(item); keeper.tick(); await settle(); keeper.tick();
  for (const t of [10, 60, 400, 900]) { player.t = t; clock += 16000; keeper.tick(); }
  await keeper.close(); await keeper._chain;
  assert.equal((await store.get('mix')).resume.at, 900);
  // paused: written at once
  clock += 1000; player.t = 1000; keeper.tick(); player.playing = false; keeper.tick(); await keeper._chain; assert.equal((await store.get('mix')).resume.at, 1000);
  // another recording, then back: starts where it was left
  player.play({ id: 'song', duration: 200 }); keeper.tick(); await settle(); keeper.tick();
  player.play(item); keeper.tick(); await settle(); await settle(); keeper.tick();
  assert.equal(player.t, 1000, 'resumed');
  // played to the end: cleared
  clock += 16000; player.t = 3590; keeper.tick(); player.playing = false; keeper.tick(); await keeper._chain; assert.equal((await store.get('mix')).resume.at, 0);
  // and a song never gets a place
  assert.equal((await store.get('song')).resume, undefined);
});
console.log(`resume: ${n} groups passed`);
