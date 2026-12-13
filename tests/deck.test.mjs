// The CD deck's pure parts (src/lib/deck.js): time code, the display, the keypad, the track grid, varispeed, the meter.
import { timecode, shownTime, eom, queueTimes, entryDigit, entryNext, entryTarget, grid, rangeLimits, clampSpeed, speedText, pctOf, toDb, meterLit, meterZone, digits, SEG, FPS, cueSlots, crossed, envelope, findSound, reviewEndFrom, scanStep, INTRO_SECONDS, discTimes, pickDisc, albumDisc, trackNo, placeOf } from '../src/lib/deck.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const J = JSON.stringify;

t('time code counts minutes, seconds and frames (75 a second)', J(timecode(0)) === J(['00', '00', '00']) && J(timecode(61.5)) === J(['01', '01', '37']) && J(timecode(59 + 74 / FPS)) === J(['00', '59', '74']), J(timecode(61.5)));
t('…never shows frame 75, and shows only the last two digits of the minutes', J(timecode(1 - 1e-9)) === J(['00', '01', '00']) && J(timecode(100 * 60 + 5)) === J(['00', '05', '00']));
t('…and nothing negative', J(timecode(-3)) === J(['00', '00', '00']));

const at = { pos: 30, dur: 200, before: 400, total: 1000 };
t('elapsed: the track time, or the queue time with disc on', shownTime({ ...at }).secs === 30 && shownTime({ ...at, disc: true }).secs === 430 && !shownTime(at).minus);
t('remain: to the end of the track, or of the queue with disc on', shownTime({ ...at, mode: 'remain' }).secs === 170 && shownTime({ ...at, mode: 'remain', disc: true }).secs === 570 && shownTime({ ...at, mode: 'remain' }).minus);
t('total remain: to the end of the queue', shownTime({ ...at, mode: 'total' }).secs === 570);
t('end of music: only while playing, in the last 15 s', eom({ pos: 186, dur: 200, playing: true }) && !eom({ pos: 184, dur: 200, playing: true }) && !eom({ pos: 190, dur: 200, playing: false }) && !eom({ pos: 0, dur: 0, playing: true }));
t('queue times skip unknown lengths', J(queueTimes([{ duration: 100 }, {}, { duration: 50 }, { duration: 20 }], 2)) === J({ before: 100, total: 170 }));

let e = entryDigit(null, '1'); e = entryDigit(e, '2'); e = entryNext(e); e = entryDigit(e, '3'); e = entryNext(e); e = entryDigit(e, '0'); e = entryDigit(e, '5'); e = entryNext(e); e = entryDigit(e, '3'); e = entryDigit(e, '7');
t('keypad: track 12 at 3:05, frame 37', J(e.v) === J(['12', '3', '05', '37']) && e.f === 3, J(e));
const tg = entryTarget(e, { index: 0, count: 20, durOf: () => 300 });
t('…goes to the 12th track of the queue at 185.49 s', tg.index === 11 && Math.abs(tg.at - (185 + 37 / 75)) < 1e-9, J(tg));
t('a time alone stays on this track', entryTarget(entryDigit(entryNext(null), '2'), { index: 4, count: 9 }).index === 4 && entryTarget(entryDigit(entryNext(null), '2'), { index: 4, count: 9 }).at === 120);
t('a track that is not there, or past its end, is refused', !!entryTarget(entryDigit(null, '9'), { index: 0, count: 5 }).error && /only 01:00/.test(entryTarget(entryDigit(entryNext(entryDigit(null, '1')), '2'), { index: 0, count: 5, durOf: () => 60 }).error));
t('…and so are 60 seconds or 75 frames', !!entryTarget({ f: 2, v: ['', '', '60', ''] }, { index: 0, count: 1 }).error && !!entryTarget({ f: 3, v: ['', '', '', '75'] }, { index: 0, count: 1 }).error);
t('the track field takes three digits (a long queue), the others two', entryDigit(entryDigit(entryDigit(entryDigit(null, '1'), '2'), '3'), '4').v[0] === '234' && entryDigit(entryDigit(entryDigit(entryNext(null), '1'), '2'), '3').v[1] === '23');
t('Time wraps from frames back to the track', entryNext({ f: 3, v: ['', '', '', ''] }).f === 0);

const g = grid(21, 30);      // index 21 is the 22nd track
t('the grid shows the page of 20 the track is on', g[0].n === 21 && g[1].current && g[0].played && !g[2].played && g[9].has && !g[10].has, J(g.slice(0, 3)));
t('…and the first page before anything plays', grid(-1, 3)[0].n === 1 && !grid(-1, 3).some(c => c.current));

t('ranges: ±8 in 0.1 steps, wide 50–150 % in whole percent', J(rangeLimits(8)) === J({ min: -8, max: 8, step: 0.1 }) && J(rangeLimits(50)) === J({ min: -50, max: 50, step: 1 }));
t('a speed is kept inside the range and on its steps', clampSpeed(9.3, 8) === 8 && Math.abs(clampSpeed(3.14, 8) - 3.1) < 1e-9 && clampSpeed(-37.4, 50) === -37);
t('speed text: signed, one decimal (none on the wide range)', speedText(3.4, 8) === '+3.4%' && speedText(-2, 10) === '−2.0%' && speedText(0, 8) === '±0.0%' && speedText(25, 50) === '+25%');
t('a rate becomes a percent to the tenth', pctOf(1.034) === 3.4 && pctOf(0.92) === -8 && pctOf(1) === 0);

t('dBFS of a peak', toDb(1) === 0 && Math.abs(toDb(0.5) + 6.0206) < 1e-3 && toDb(0) === -Infinity);
const m = meterLit(-6.5, -2.5);
t('the meter lights up to the level and holds the peak (−2.5 holds on the −3 segment)', m.lit === 13 && m.hold === 16 && meterLit(-Infinity, -Infinity).lit === 0 && meterLit(-Infinity, -Infinity).hold === -1, J(m));
t('meter zones: green to −12, amber to −4, red above', meterZone(9) === 'ok' && meterZone(10) === 'warn' && meterZone(16) === 'bad');
t('every digit lights the right segments (8 all, 1 the right side, minus the middle)', SEG[8] === 'abcdefg' && SEG[1] === 'bc' && J(digits('0-')) === J(['abcdef', 'g']) && digits(' ')[0] === '');

// ---- phase 2: cues
t('time to the stop cue, and as remain without one', shownTime({ pos: 30, dur: 200, mode: 'cue', stop: 45 }).secs === 15 && shownTime({ pos: 30, dur: 200, mode: 'cue', stop: 45 }).minus && shownTime({ pos: 30, dur: 200, mode: 'cue' }).secs === 170);
t('end of music counts to the stop cue while it is ahead, then to the end of the track', eom({ pos: 31, dur: 200, playing: true, stop: 45 }) && !eom({ pos: 20, dur: 200, playing: true, stop: 45 }) && !eom({ pos: 50, dur: 200, playing: true, stop: 45 }));
const cs = cueSlots([{ kind: 'cue', slot: 1, at: 5, created: 1 }, { kind: 'cue', slot: 1, at: 9, created: 3 }, { kind: 'cue', slot: 3, at: 2, to: 4, created: 2 }, { kind: 'note', at: 1, slot: 2 }, { kind: 'cue', slot: 7, at: 1 }, { kind: 'cue', slot: 2, at: null }]);
t('cue slots: the newest cue note of each slot; other notes, other slots and untimed notes are ignored', cs[1].at === 9 && cs[2] === null && cs[3].to === 4, J(cs));
t('crossing a point between two readings', crossed(9.98, 10.02, 10) && !crossed(10, 10.04, 10) && !crossed(10.1, 10.2, 10) && crossed(3, 12, 10));
const R = 7500, sig = new Float32Array(R * 3); for (let i = Math.round(R * 1.2); i < Math.round(R * 2.4); i++) sig[i] = 0.5 * Math.sin(i / 3); for (let i = 0; i < sig.length; i++) sig[i] += i % 2 ? 0.0005 : -0.0005;      // hiss at −66 dB
const env = envelope([sig], R);
t('the envelope has one peak per CD frame', env.length === 3 * FPS && env[0] < 0.001 && env[Math.round(1.5 * FPS)] > 0.4, String(env.length));
t('auto cue: a start set in the silence moves forward to the first sound (on a frame)', Math.abs(findSound(env, 0.3, -48, 1) - 1.2) < 1 / FPS + 1e-9, String(findSound(env, 0.3, -48, 1)));
t('…a start set in the music stays where it is', Math.abs(findSound(env, 1.8, -48, 1) - 1.8) < 1 / FPS + 1e-9);
t('…a stop set after the music moves back to where the sound ends', Math.abs(findSound(env, 2.9, -48, -1) - 2.4) < 1 / FPS + 1e-9, String(findSound(env, 2.9, -48, -1)));
t('…the hiss counts as sound only when the level is set below it, and nothing found is null', findSound(env, 0, -70, 1) === 0 && findSound(env, 2.5, -48, 1) === null && findSound(env, 1.1, -48, -1) === null);
t('end review: 7 s before the stop, 3 s more for each press, never before the start cue', reviewEndFrom(60) === 53 && reviewEndFrom(60, 3) === 47 && reviewEndFrom(10, 2, 4) === 4);
t('intro scan: play the first seconds, then the next track, and stop once round the queue', scanStep({ pos: INTRO_SECONDS - 1, next: 3, first: 1 }) === 'play' && scanStep({ pos: INTRO_SECONDS, next: 3, first: 1 }) === 'next' && scanStep({ pos: 12, next: 1, first: 1 }) === 'done' && scanStep({ pos: 12, next: null, first: 0 }) === 'done');

// ---- following the album or playlist
const A1 = { title: 'a1', album: 'Alb', track: 1, disc: 1, duration: 100 }, A2 = { title: 'a2', album: 'Alb', track: 2, disc: 1, duration: 200 }, B1 = { title: 'b1', album: 'Alb', track: 1, disc: 2, duration: 50 }, B3 = { title: 'b3', album: 'Alb', track: 3, disc: 2, duration: 70 }, X = { title: 'x', album: 'Other', track: 5, duration: 30 }, ST = { title: 'stems', kind: 'render' };
const album = [A1, A2, B1, B3];
t('an album with two discs counts the disc the track is on', J(albumDisc(album, B3).tracks.map(t => t.title)) === J(['b1', 'b3']) && albumDisc(album, B3).discs === 2 && albumDisc([A1, A2], A2).tracks.length === 2);
const pl = { kind: 'playlist', name: 'Mix', items: [X, B3, A1] };
t('auto follows the playlist playback came from', (d => d.kind === 'playlist' && d.index === 1 && d.name === 'Mix')(pickDisc({ item: B3, queue: [B3], index: 0, from: pl, album })));
t('…else the track\'s album (its disc), whatever the queue is', (d => d.kind === 'album' && d.index === 1 && d.tracks.length === 2 && d.name === 'Alb')(pickDisc({ item: B3, queue: [X, B3], index: 1, album })));
t('…and the queue when there is no album (a stem set) or the track is not on it', pickDisc({ item: ST, queue: [X, ST], index: 1 }).kind === 'queue' && pickDisc({ item: ST, queue: [ST], index: 0, album: [] }).index === 0);
t('a playlist that does not hold the track is not followed', pickDisc({ item: A2, queue: [A2], index: 0, from: pl, album }).kind === 'album');
t('follow album, playlist or queue chooses it, falling back to the queue', pickDisc({ follow: 'album', item: X, queue: [X, B3], index: 0, from: pl, album }).kind === 'queue' && pickDisc({ follow: 'album', item: B3, queue: [X, B3], index: 1, from: pl, album }).kind === 'album' && pickDisc({ follow: 'queue', item: B3, queue: [X, B3], index: 1, from: pl, album }).index === 1);
const ad = pickDisc({ item: B3, queue: [B3], index: 0, album }), pd = pickDisc({ item: B3, queue: [B3], index: 0, from: pl, album });
t('track numbers: an album shows the tag\'s number, a playlist the place', trackNo(ad, ad.index) === 3 && trackNo(pd, pd.index) === 2);
t('the keypad\'s track number is the tag\'s on an album, the place on a playlist', placeOf(ad, 3) === 1 && placeOf(ad, 2) === -1 && placeOf(pd, 3) === 2 && placeOf(pd, 4) === -1);
const e3 = entryDigit(null, '3'), tg3 = entryTarget(e3, { index: 0, count: 2, place: n => placeOf(ad, n), numberOf: i => trackNo(ad, i) });
t('…so 3, Enter on disc 2 goes to its second place', tg3.index === 1 && tg3.at === 0, J(tg3));
t('disc times count the disc, and say when a length is missing', J(discTimes([A1, A2], 1)) === J({ before: 100, total: 300, unknown: false, unknownBefore: false }) && discTimes([{ title: 'n' }, A1], 1).unknownBefore && !discTimes([A1, { title: 'n' }], 0).unknownBefore && discTimes([A1, { title: 'n' }, A2], 2).unknown && !discTimes([A1, { title: 'n' }], 1, 40).unknown && discTimes([A1, { title: 'n' }], 1, 40).total === 140 && !discTimes([{ title: 'n' }, A1], 1, 0, t => t.duration || 25).unknown);
t('grid cells carry the track numbers', J(grid(0, 2, 20, i => [11, 12][i]).slice(0, 3).map(c => c.n)) === J([11, 12, 3]));

console.log(bad ? `\n${bad} FAILED` : '\nall deck tests pass'); process.exit(bad ? 1 : 0);
