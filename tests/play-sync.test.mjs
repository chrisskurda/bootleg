import { PlaySync } from '../src/lib/sources/play-sync.js';
import { playStats } from '../src/lib/play-stats.js';
import { PlayHistory } from '../src/lib/play-history.js';
import { NotesStore } from '../src/lib/notes.js';
import { subsonic } from '../src/lib/sources/subsonic.js';
import { jellyfin } from '../plugins/jellyfin/jellyfin-logic.js';
import { plex } from '../plugins/plex/plex-logic.js';
let bad = 0; const t = (name, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? '   ' + note : ''}`); if (!ok) bad++; };

const notes = new NotesStore(), history = new PlayHistory(), key = 'file:srv:c1/9#100', local = 'file:/m/a.flac#1';
let since = 0, down = false; const told = [], errors = [];
const plugin = { id: 'srv', name: 'Server', reportPlay: async (ses, id, at) => { if (down) throw new Error('offline'); told.push([id, at]); } };
const sync = new PlaySync({ notes, history, getPlugin: id => (id === 'srv' ? plugin : null), sessionOf: () => ({}), enabledSince: () => since, onError: e => errors.push(e) });
const total = async () => playStats({ events: await history.all(), reported: await history.reported(), records: (await notes.b.all()).filter(r => r.key.startsWith('t:')).map(r => r.value) }).get(key)?.plays || 0;
const tracks = count => [{ key, item: { id: '9', playCount: count, lastPlayed: 500 } }, { key: 'file:srv:c1/10#1', item: { id: '10', playCount: 0 } }];

await sync.pull(plugin, 'c1', tracks(5));
t('a server\'s count comes in; a track never played gets no record', await total() === 5 && (await notes.b.all()).length === 1);
t('nothing new, nothing written', await sync.pull(plugin, 'c1', tracks(5)) === 0);
await history.record([{ ts: 1000, key, type: 'play' }, { ts: 3000, startedAt: 2900, key, type: 'play' }, { ts: 3100, key, type: 'skip' }, { ts: 3200, key: local, type: 'play' }]);
await sync.flush(); t('reporting is off until turned on', told.length === 0);
since = 2000; down = true; await sync.flush(); t('a server that fails is tried again later', told.length === 0 && errors.length === 1);
down = false; await sync.flush(); await sync.flush();
t('only plays since it was turned on are told, once, with when they started', JSON.stringify(told) === '[["9",2900]]', JSON.stringify(told));
await sync.pull(plugin, 'c1', tracks(6));
t('the server counting our play does not count it twice', await total() === 7, String(await total()));

// plays another player streamed: it told the server itself, or has taken that on
await history.record([{ ts: 4000, key, type: 'play', via: 'stream', told: 4001 }], 'pod-1');
await history.record([{ ts: 4100, key, type: 'play', via: 'stream', teller: 'player' }], 'pod-1');
const before = told.length; await sync.flush();
t('a play the player told the server, or will, is not reported from here', told.length === before, JSON.stringify(told));
await sync.pull(plugin, 'c1', tracks(7));      // the server has the first of the two by now
t('the server counting a streamed play does not count it twice', await total() === 9, String(await total()));
const { mergeOutbox } = await import('../src/lib/devices.js');
await mergeOutbox(notes, [{ file: 'pod-1-5.jsonl', events: [{ ts: 4200, track: key, type: 'told', of: 4100 }] }], { history, known: () => true });
await sync.pull(plugin, 'c1', tracks(8));
t('a later "told" from the player settles the other one', await total() === 9 && (await history.held()).length === 0, String(await total()));

// each server's own request
const seen = [], net = async (url, init = {}) => { seen.push([init.method || 'GET', url]); return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), json: async () => ({ 'subsonic-response': { status: 'ok' }, MediaContainer: {} }) }; };
await jellyfin(net).reportPlay({ base: 'http://j', config: { userId: 'u', token: 'T', deviceId: 'd' } }, 'abc', 0);
t('Jellyfin: the item is marked played, with the time', seen.at(-1)[0] === 'POST' && seen.at(-1)[1].startsWith('http://j/Users/u/PlayedItems/abc?DatePlayed=1970-01-01'), seen.at(-1)[1]);
await plex(net).reportPlay({ base: 'http://p', config: { clientId: 'c', token: 'T' } }, '42');
t('Plex: scrobble', seen.at(-1)[1] === 'http://p/:/scrobble?key=42&identifier=com.plexapp.plugins.library', seen.at(-1)[1]);
t('Subsonic offers it too', typeof subsonic.reportPlay === 'function');
console.log(bad ? `\n${bad} FAILED` : '\nall play sync tests pass'); process.exit(bad ? 1 : 0);
