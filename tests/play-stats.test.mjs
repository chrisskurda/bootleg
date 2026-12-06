import { playStats, addedWithin, mostPlayed, sortTracks, TrackStats } from '../src/lib/play-stats.js';
import { PlayHistory } from '../src/lib/play-history.js';
import { NotesStore } from '../src/lib/notes.js';
import { ruleTracks, ruleLabel } from '../src/lib/offline.js';
import { selectionFor, hasSelection } from '../src/lib/devices.js';
let bad = 0; const t = (name, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const DAY = 86400000, now = 1000 * DAY;

const events = [{ key: 'a', type: 'play', ts: 10 }, { key: 'a', type: 'play', ts: 30 }, { key: 'a', type: 'skip', ts: 40 }, { key: 'b', type: 'skip', ts: 5 }];
const records = [{ key: 'a', plays: [{ source: 'ipod:1', count: 5, skips: 1, lastPlayed: 20, added: 7 }, { source: 'server:subsonic:c', count: 4, collected: 50 }] }, { key: 'c', plays: [{ source: 'server:x', count: 1, collected: 50 }] }];
const told = (key, source, n, at = 1) => Array.from({ length: n }, (_, i) => ({ key, source, event: key + i + at, at }));
const added = new Map([['a', { added: 100, estimated: true }], ['b', { added: now - DAY, estimated: false }], ['d', { added: now - 40 * DAY, estimated: false }]]);
const reported = [...told('a', 'server:subsonic:c', 2), ...told('a', 'server:subsonic:c', 1, 60), ...told('c', 'server:x', 3)];      // one was told after the count was read
const stats = playStats({ events, records, added, reported });
const a = stats.get('a');
t('plays: history, plus imported counts, plus a server\'s count less what was reported to it', a.plays === 2 + 5 + 2 && a.skips === 2 && a.lastPlayed === 30 && a.lastSkipped === 40, JSON.stringify(a));
t('a server behind on its count never takes plays away', stats.get('c').plays === 0);
t('added: the earliest of the dates known', a.added === 7 && a.estimated === false);
t('recently added, newest first', addedWithin(stats, 30, now).join() === 'b' && addedWithin(stats, 60, now).join() === 'b,d');
t('most played', mostPlayed(stats, 5).join() === 'a');
const list = ['b', 'a', 'z'], keyOf = x => x;
t('sorts keep the library order where equal; never played is a selection', sortTracks(list, 'plays', stats, keyOf).join() === 'a,b,z' && sortTracks(list, 'added', stats, keyOf).join() === 'b,a,z' && sortTracks(list, 'never', stats, keyOf).join() === 'b,z' && sortTracks(list, 'library', stats, keyOf) === list);

const byKey = new Map(['a', 'b', 'd'].map(key => [key, { id: key }]));
const busy = playStats({ events: [{ key: 'gone', type: 'play', ts: 1 }, { key: 'gone', type: 'play', ts: 2 }, { key: 'd', type: 'play', ts: 3 }] });
t('offline rules: most played skips tracks that are gone', ruleTracks({ type: 'most-played', count: 1 }, { byKey, stats: busy }).map(x => x.id).join() === 'd' && /most played/.test(ruleLabel({ type: 'most-played', count: 1 })));
t('offline rules: recently added', ruleTracks({ type: 'recent', days: 100000 }, { byKey, stats: new Map([['b', { added: Date.now() }]]) }).map(x => x.id).join() === 'b');
t('device selections: both rules choose tracks', selectionFor({ select: { most_played: 1 } }, { playlists: [], byKey, stats: busy }).tracks.map(x => x.id).join() === 'd' && hasSelection({ select: { recent_days: 7 } }) && !hasSelection({ select: { recent_days: 0 } }));

{ const history = new PlayHistory(), notes = new NotesStore(), live = new TrackStats({ history, notes });
  await history.record([{ ts: 1, key: 'k', type: 'play' }]); await notes.setPlays('k', { source: 'ipod:1', count: 2 });
  await new Promise(r => setTimeout(r, 600));
  t('the statistics follow the history and the notes', live.get('k')?.plays === 3 && live.version > 0);
  await history.deviceId(); await history.noteAdded([{ key: 'k', root: '', fileTime: 0 }]); await history.hold([{ type: 'x' }]);
  await history.clear(); await live.refresh();
  t('clearing deletes plays and held events; dates and imported counts stay', (await history.all()).length === 0 && (await history.held()).length === 0 && live.get('k').plays === 2 && live.get('k').added > 0 && (await history.deviceId()).startsWith('desktop-')); }
console.log(bad ? `\n${bad} FAILED` : '\nall play statistics tests pass'); process.exit(bad ? 1 : 0);
