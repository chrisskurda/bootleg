import { PlayHistory, historyEntry, playerOfFile } from '../src/lib/play-history.js';
import { NotesStore } from '../src/lib/notes.js';
let bad = 0; const t = (name, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? '   ' + note : ''}`); if (!ok) bad++; };

t('the player comes from the outbox file name', playerOfFile('/Volumes/C/.bootleg/outbox/pod-3b9e-1795003700123.jsonl') === 'pod-3b9e' && playerOfFile('x') === '');
const play = { ts: 1000, track: 'file:/m/a.flac#1', type: 'play', seconds: 200, complete: true, clock: 'estimated', later: 'field' };
const entry = historyEntry(play, 'pod-1');
t('an entry keeps every field, the unknown ones too', entry.key === play.track && entry.player === 'pod-1' && entry.clock === 'estimated' && entry.later === 'field' && !('track' in entry), JSON.stringify(entry));
t('only plays and skips with a track and a time are history', !historyEntry({ ts: 1, track: 'k', type: 'rating' }) && !historyEntry({ track: 'k', type: 'play' }) && !historyEntry({ ts: 1, type: 'skip' }));

const history = new PlayHistory();
t('new entries are counted once', await history.record([play, { ...play, ts: 2000, type: 'skip' }, play], 'pod-1') === 2 && await history.record([play]) === 0);
await history.hold([{ ts: 3, type: 'new-kind' }], 'pod-1');
const part = JSON.parse(JSON.stringify(await history.export())), other = new PlayHistory();
await other.import(part); await other.import(part);
t('export → import twice adds each entry once', (await other.all()).length === 2 && (await other.held()).length === 1 && (await other.all())[0].player === 'pod-1');
await other.import(undefined); await other.import({ events: 'junk', held: [null] });
t('a notes file without history, or with a damaged one, is fine', (await other.all()).length === 2 && (await other.held()).length === 1);

const notes = new NotesStore(); let moved;
notes.addEventListener('rekey', e => { moved = history.rekey(e.detail); });
await notes.rekey({ 'file:/m/a.flac#1': 'file:/m/a.flac#2' }); await moved;
t('history follows a rekeyed file, even one without notes', (await history.all()).every(e => e.key === 'file:/m/a.flac#2') && await history.record([{ ...play, track: 'file:/m/a.flac#2' }]) === 0);

await notes.setRating('k', 4); const before = (await notes.get('k')).updated; await new Promise(r => setTimeout(r, 5));
await notes.setPlays('k', { source: 'ipod:1', count: 3 });
t('collecting play counts does not make a record look newer', (await notes.get('k')).updated === before && (await notes.get('k')).plays[0].count === 3);
// love: a choice with a time, still carried as the tag `starred`
{ const one = new NotesStore(), k = 'file:/m/l.flac#1';
  await one.setTags(k, ['live']); await one.setRating(k, 4); const rated = (await one.get(k)).updated; await new Promise(r => setTimeout(r, 5));
  await one.setLoved(k, true); let rec = await one.get(k);
  t('loving writes the tag too, and leaves the rating\'s time alone', rec.loved && rec.tags.join() === 'live,starred' && rec.updated === rated);
  const loved = JSON.parse(JSON.stringify(await one.export()));
  await new Promise(r => setTimeout(r, 5)); await one.setLoved(k, false); await one.import(loved); rec = await one.get(k);
  t('an older love does not come back when files are merged', !rec.loved && !rec.tags.includes('starred') && rec.tags.includes('live'), JSON.stringify(rec));
  const two = new NotesStore(); await two.import({ format: 'bootleg-notes', version: 1, tracks: [{ key: k, tags: ['starred'], updated: 1 }], playlists: [] });
  t('a star from before is a love', (await two.get(k)).loved && (await two.find({ loved: true })).length === 1 && (await two.allTags()).length === 0);
  await two.setTags(k, []); t('taking the tag off (a server, an older player) takes the love back', !(await two.get(k)).loved);
  const pl = await two.savePlaylist({ name: 'P', items: [] }); await two.setPlaylistLoved(pl.id, true); await two.savePlaylist({ id: pl.id, name: 'P', items: ['x'] });
  t('a playlist keeps its heart when it is saved again', (await two.playlists())[0].loved === true);
  const { mergeOutbox } = await import('../src/lib/devices.js'); await two.setLoved(k, true, 5000);
  await mergeOutbox(two, [{ file: 'x', events: [{ ts: 4000, track: k, type: 'tags', tags: [], remove: ['starred'] }] }], { history: new PlayHistory() });
  const kept = (await two.get(k)).loved; await mergeOutbox(two, [{ file: 'x', events: [{ ts: 6000, track: k, type: 'tags', tags: [], remove: ['starred'] }] }], { history: new PlayHistory() });
  t('from a device, only a later choice changes a love', kept && !(await two.get(k)).loved); }

console.log(bad ? `\n${bad} FAILED` : '\nall play history tests pass'); process.exit(bad ? 1 : 0);
