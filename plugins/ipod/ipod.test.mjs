// iPod plugin: the page logic, and the page driving an import against a mocked native part.
import { alreadyInLibrary, wallClockToMs, annotationsFor, summarize, errorText, sourceId, IMPORT_TAG } from './ipod-logic.js';
import { activate } from './index.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };

const ipodTrack = (id, extra = {}) => ({ id, title: `Song ${id}`, artist: 'Band', album: 'Record', lengthMs: 200_000, rating: 0, playCount: 0, skipCount: 0, lastPlayed: null, lastSkipped: null, dateAdded: null, location: `:iPod_Control:Music:F00:S${id}.mp3`, media: 'audio', ...extra });

{ // matching tracks the library already has
  const library = [
    { kind: 'track', title: 'Sóng 1', artist: 'BAND', album: 'record', duration: 201 },
    { kind: 'track', title: 'Song 2', artist: 'Band', album: 'Record', duration: 260 },
    { kind: 'track', title: 'Song 3', artist: 'Band', album: 'Record' },
  ];
  const found = alreadyInLibrary([ipodTrack(1), ipodTrack(2), ipodTrack(3), ipodTrack(4)], library);
  t('same artist, album and title, ignoring case and accents, length within 2 s', found.has(1));
  t('a different length is a different recording', !found.has(2));
  t('an unknown length still matches by name', found.has(3));
  t('a track the library lacks is not matched', !found.has(4) && found.size === 2, [...found].join());
}

{ // times: the iPod's wall clock, read in this computer's time zone
  const ms = wallClockToMs(1_251_996_121); // 2009-09-03 16:42:01 on the wall clock
  const d = new Date(ms);
  t('a wall-clock time keeps its hour and minute in the local zone', d.getFullYear() === 2009 && d.getMonth() === 8 && d.getDate() === 3 && d.getHours() === 16 && d.getMinutes() === 42, d.toString());
  t('never is null', wallClockToMs(null) === null && wallClockToMs(0) === null);
}

{ // what an imported track brings along
  const track = ipodTrack(7, { rating: 80, playCount: 16, skipCount: 3, lastPlayed: 1_251_996_121, dateAdded: 1_200_673_000 });
  const scan = { database: { id: '00112233aabbccdd', tracks: [track] } };
  const a = annotationsFor(track, { source: sourceId(scan), label: 'My iPod', model: '', importedAt: Date.UTC(2026, 11, 3), timeZone: 'America/New_York' });
  t('four stars from a rating of 80', a.rating === 4);
  t('play counts keep their source, count, skips and times', a.plays.source === 'ipod:00112233aabbccdd' && a.plays.count === 16 && a.plays.skips === 3 && a.plays.lastPlayed === wallClockToMs(1_251_996_121) && a.plays.timeZone === 'America/New_York');
  t('provenance says where it came from, dated by when it was added', a.provenance.source === 'iPod import' && /^2008-01-1[89]$/.test(a.provenance.date) && a.tags.includes(IMPORT_TAG), JSON.stringify(a.provenance));
  t('an unrated track sets no rating', annotationsFor(ipodTrack(8), { source: 's', label: 'l', importedAt: 0 }).rating === 0);
}

{ // the counts the page shows
  const scan = { database: { tracks: [ipodTrack(1, { rating: 100, playCount: 2 }), ipodTrack(2), ipodTrack(3), ipodTrack(4), ipodTrack(5)] }, missing: [4], protected: [2], video: [3] };
  const c = summarize(scan, new Set([5]), true);
  t('copied, protected, video, missing and already-in-library are counted apart', c.toCopy === 1 && c.protected === 1 && c.video === 1 && c.missing === 1 && c.inLibrary === 1 && c.rated === 1 && c.played === 1, JSON.stringify(c));
  t('with skipping off, tracks already in the library are copied too', summarize(scan, new Set([5]), false).toCopy === 2);
}

t('an error code becomes a sentence', /iPhone or iPod touch/.test(errorText({ code: 'ios-device', detail: 'x' })) && errorText(new Error('boom')) === 'boom');

{ // the page: an import, then a cancelled one that still brings in what was copied
  const imported = []; let on, finish, fail;
  const scan = { database: { id: 'aa', tracks: [ipodTrack(1, { rating: 60, playCount: 5 }), ipodTrack(2)] }, missing: [], protected: [], video: [], sysinfo: {} };
  const settings = new Map([['dest', '/music']]);
  const api = {
    settings: { get: (k, d) => (settings.has(k) ? settings.get(k) : d), set: (k, v) => settings.set(k, v) },
    ui: { addView: () => () => {} }, toast: () => {}, dialog: { folder: async () => null },
    library: { tracks: [], roots: () => ['/music'], import: async (paths, ann) => { for (const p of paths) imported.push({ path: p, ...ann(p) }); return paths; } },
    native: {
      invoke: async (cmd, args) => (cmd === 'scan' ? scan : []),
      job: (cmd, args, cb) => { on = cb; on.args = args; return { done: new Promise((ok, no) => { finish = ok; fail = no; }), cancel() {} }; },
    },
  };
  const page = activate(api);
  await page._test.open('/Volumes/IPOD');
  t('opening reads the iPod', page._test.state.scan === scan && page._test.state.status === 'idle');
  let run = page._test.runImport();
  t('the request names the iPod, the destination and nothing to skip', on.args.request.root === '/Volumes/IPOD' && on.args.request.destination === '/music' && on.args.request.skipTrackIds.length === 0);
  on({ type: 'event', data: { trackId: 1, path: '/music/Band/Record/01 Song 1.mp3' } });
  on({ type: 'event', data: { trackId: 2, error: { code: 'source-unreadable', detail: 'x' } } });
  finish({ copied: 1, failed: 1, skipped: [], deviceStopped: false });
  await run;
  t('copied files enter the library with their plays and rating', imported.length === 1 && imported[0].plays.count === 5 && imported[0].rating === 3 && imported[0].plays.source === 'ipod:aa', JSON.stringify(imported[0]?.plays));
  t('a failed track is reported', page._test.state.result.failed.length === 1);

  run = page._test.runImport();
  on({ type: 'event', data: { trackId: 2, path: '/music/Band/Record/02 Song 2.mp3' } });
  const cancelled = new Error('cancelled'); cancelled.cancelled = true; fail(cancelled);
  await run;
  t('after a cancel, what was copied still enters the library', imported.length === 2 && imported[1].path.endsWith('02 Song 2.mp3') && /Cancelled/.test(page._test.state.result.stopped));
  page.stop();
}

console.log(bad ? `\n${bad} FAILED` : '\nall iPod plugin tests pass'); process.exit(bad ? 1 : 0);
