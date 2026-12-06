import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { ListenTracker, needed, outcome } from '../src/lib/listening.js';
import { PlayRecorder, rootOf, viaOf } from '../src/lib/listening-history.js';
import { PlayHistory } from '../src/lib/play-history.js';
let bad = 0; const t = (name, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const dir = new URL('../vendor/bootleg-listening/', import.meta.url), read = name => fs.readFileSync(new URL(name, dir));
const source = JSON.parse(read('SOURCE.json')), cases = JSON.parse(read('listening_cases.json'));
t('the vendored cases are the copy SOURCE.json names', Object.entries(source.files).every(([name, hash]) => hash === 'sha256:' + createHash('sha256').update(read(name)).digest('hex')));

for (const c of cases.outcomes) t('outcome: ' + c.name, (outcome(c.heard, c.duration, c.complete) || 'none') === c.expect);
for (const c of cases.listens) {
  let now = 0, pos = 0; const tracker = new ListenTracker({ now: () => now }), item = { duration: c.duration }, done = [];
  const report = (wait, to, playing) => { now += wait * 1000; pos = to; const ev = tracker.tick(item, pos, playing); if (ev.ended) done.push(ev.ended.listen); };
  report(0, 0, true);
  for (const [op, n] of c.steps) {
    if (op === 'play') for (let i = 0; i < n; i++) report(1, pos + 1, true);
    else if (op === 'pause') for (let i = 0; i < n; i++) report(1, pos, false);
    else if (op === 'sleep') report(n, pos + n, true);
    else report(1, n, true);
  }
  done.push(tracker.cur);
  const got = done.map(l => [Math.round(l.heard), outcome(l.heard, c.duration, false) || 'none']);
  t('listen: ' + c.name, JSON.stringify(got) === JSON.stringify(c.expect.map(e => [e.heard, e.outcome])), JSON.stringify(got));
}
t('needed: half, at most four minutes', needed(200) === 100 && needed(3600) === 240 && needed(0) === 240);

// the recorder: this computer's player into the history
{ let now = 1_000_000; const history = new PlayHistory();
  const A = { kind: 'track', title: 'A', artist: 'X', album: 'Y', key: 'a', duration: 100 }, B = { ...A, title: 'B', key: 'b' };
  const player = { item: null, playing: false, video: false, p: 0, pos() { return this.p; }, dur() { return this.item?.duration || 0; } };
  const recorder = new PlayRecorder({ player, history, keyOf: i => i.key, now: () => now });
  const play = (item, from, to) => { player.item = item; player.playing = true; for (let p = from; p <= to; p++) { player.p = p; recorder.tick(); if (p < to) now += 1000; } };
  play(A, 0, 60); await recorder._chain;
  const early = await history.all();
  t('a play is stored as soon as it counts', early.length === 1 && early[0].type === 'play' && early[0].seconds === 50 && early[0].player.startsWith('desktop-') && early[0].title === 'A', JSON.stringify(early));
  now += 1000; play(B, 0, 10); await recorder._chain;
  t('leaving it writes what was heard in the end, on the same entry', (await history.all()).length === 1 && (await history.all())[0].seconds === 60);
  now += 500; await recorder.close();
  const all = await history.all();
  t('a track left early is a skip; closing ends the listen', all.length === 2 && all[1].type === 'skip' && all[1].key === 'b' && all[1].seconds === 10, JSON.stringify(all));
  now += 1000; play(A, 0, 99); now += 1000; play(B, 0, 0); await recorder._chain;
  t('a track played to its end is marked complete', (await history.all()).find(e => e.ts > all[1].ts)?.complete === true);
  const count = (await history.all()).length; player.video = true; play(A, 0, 80); await recorder.close();
  t('a music video is not recorded as the track', (await history.all()).length === count);
  player.video = false; play(B, 0, 99); now += 1000; player.p = 100; player.playing = false; recorder.tick(); recorder.tick(); await recorder._chain;
  const last = (await history.all()).at(-1);
  t('the last track of a queue is finished when it stops, once', last.key === 'b' && last.complete && last.seconds === 100 && (await history.all()).length === count + 1, JSON.stringify(last));
  t('how it was played: a file, a copy of a server track, or a stream', viaOf({ src: { path: '/m/a' } }) === 'file' && viaOf({ src: { kind: 'remote', path: 's:c/1' } }, () => 'x') === 'copy' && viaOf({ src: { kind: 'remote', path: 's:c/1' } }, () => '') === 'stream' && all[0].via === 'file');
  t('one device id for this installation', await history.deviceId() === all[0].player); }

// date added
{ const history = new PlayHistory(), old = { key: 'a', root: '/m', fileTime: 5000 };
  await history.noteAdded([old, { key: 'loose', root: '', fileTime: 5000 }], 10_000);
  await history.noteAdded([{ key: 'late-in-first-scan', root: '/m', fileTime: 6000 }], 11_000);
  let added = await history.added();
  t('tracks already in a new library root take their file time, marked estimated', added.get('a').added === 5000 && added.get('a').estimated && added.get('late-in-first-scan').added === 6000);
  t('something outside any root is dated now', added.get('loose').added === 10_000 && !added.get('loose').estimated);
  const nextRun = new PlayHistory(history.backend);
  await nextRun.noteAdded([old, { key: 'new', root: '/m', fileTime: 100 }], 20_000); added = await nextRun.added();
  t('afterwards a new track is dated now, whatever its file says, and known ones keep their date', added.get('new').added === 20_000 && added.get('a').added === 5000);
  await nextRun.rekey([['a', 'new']]); added = await nextRun.added();
  t('a rekeyed file keeps the earlier date', !added.has('a') && added.get('new').added === 5000);
  const copy = new PlayHistory(); await copy.noteAdded([{ key: 'new', root: '', fileTime: 0 }], 30_000); await copy.import(await nextRun.export());
  t('importing keeps the earlier date', (await copy.added()).get('new').added === 5000);
  t('roots: a library folder, a server connection, or none', rootOf({ src: { path: '/m/x.flac' } }, ['/m']) === '/m' && rootOf({ src: { kind: 'remote', path: 'subsonic:c1/9' } }, []) === 'subsonic:c1' && rootOf({ src: { path: '/elsewhere/x' } }, ['/m']) === ''); }
console.log(bad ? `\n${bad} FAILED` : '\nall listening tests pass'); process.exit(bad ? 1 : 0);
