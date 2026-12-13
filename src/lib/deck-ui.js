// The CD deck on Now playing (docs/plugins/DECKS.md): a front panel over the player for any track, modeled on broadcast CD
// players (Studer D730, Technics SL-P1200) with the one-line display of a modern one. It changes playback only: speed, key
// lock, where you are, and (phase 2) cue points kept as timeline notes. Its disc is the album or playlist being played (or the
// queue): track numbers, the grid, disc time and the keys follow it. The pure parts are in deck.js.
import { SEGMENTS, SEG, TIME_MODES, LEDS, RANGES, DEFAULT_RANGE, METER_DB, FIELDS, timecode, shownTime, eom, discTimes, pickDisc, trackNo, placeOf, FOLLOW, entryDigit, entryNext, entryTarget, grid, rangeLimits, clampSpeed, speedText, pctOf, toDb, meterLit, meterZone,
  CUE_KIND, CUE_SLOTS, cueSlots, crossed, envelope, findSound, AUTO_CUE_DB, DEFAULT_AUTO_CUE_DB, REVIEW_START, reviewEndFrom, scanStep } from './deck.js';
import { decodable, decodeItem } from './mixer.js';

const NS = 'http://www.w3.org/2000/svg';
const POLY = { a: '7,1 23,1 26,4 23,7 7,7 4,4', b: '27,6 30,9 30,21 27,24 24,21 24,9', c: '27,28 30,31 30,43 27,46 24,43 24,31', d: '7,45 23,45 26,48 23,51 7,51 4,48', e: '3,28 6,31 6,43 3,46 0,43 0,31', f: '3,6 6,9 6,21 3,24 0,21 0,9', g: '7,23 23,23 26,26 23,29 7,29 4,26' };
const FIELD_MSG = { track: 'ENTER TRACK', min: 'ENTER MINUTES', sec: 'ENTER SECONDS', frame: 'ENTER FRAMES' };
const ICON = { stop: 'M4 4h8v8H4z', prev: 'M3 3h2v10H3z M13 3v10L6 8z', rew: 'M8 3v10L2 8z M14 3v10L8 8z', ff: 'M2 3v10l6-5z M8 3v10l6-5z', next: 'M11 3h2v10h-2z M3 3v10l7-5z', play: 'M5 3v10l8-5z', pause: 'M4 3h3v10H4z M9 3h3v10H9z' };
const SEARCH_STEP = 0.12, SEARCH_X = 8, SHUTTLE_MAX = 32;       // search: 8× in 120 ms seeks (Technics' fast search); shuttle up to 32×
const HOLD_MS = 600, WATCH_MS = 40;                             // a cue key held this long clears it; loops, stops and reviews are checked this often
const TIME_LABEL = { elapsed: 'Elapsed', remain: 'Remain', total: 'Total remain', cue: 'To cue' };
const KIND = { album: 'ALBUM', playlist: 'PLAYLIST', queue: 'QUEUE' };

function svg(tag, attrs = {}, ...kids) { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.append(...kids); return e; }
const icon = name => svg('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' }, svg('path', { d: ICON[name], fill: 'currentColor' }));
function digit(cls) { const el = svg('svg', { viewBox: '0 0 30 52', class: 'dk-dig ' + cls, 'aria-hidden': 'true' }), segs = {}; for (const k of SEGMENTS) el.append(segs[k] = svg('polygon', { points: POLY[k] })); return { el, segs, cur: null }; }
function setDigit(d, ch, on = true) { const lit = on ? SEG[ch] ?? '' : ''; if (d.cur === lit) return; d.cur = lit; for (const k of SEGMENTS) d.segs[k].classList.toggle('on', lit.includes(k)); }
const colon = () => svg('svg', { viewBox: '0 0 10 52', class: 'dk-colon', 'aria-hidden': 'true' }, svg('circle', { cx: 5, cy: 17, r: 3 }), svg('circle', { cx: 5, cy: 37, r: 3 }));
const tc = s => timecode(s).join(':');

export function initDeck({ player, h, settings, onSettings, isShown, root, switchEl, chip, notes, keyOf, albumOf = () => null }) {
  const S = k => settings[k], set = patch => { onSettings(patch); applyAutoPause(); computeDisc(); if (built) paintControls(); };
  const range = () => (RANGES.includes(S('deckRange')) ? S('deckRange') : DEFAULT_RANGE), mode = () => (TIME_MODES.includes(S('deckTime')) ? S('deckTime') : 'elapsed');
  const chosen = () => S('nowPanel') === 'cd';
  let entry = null, msg = '', msgUntil = 0, search = 0, searchAt = 0, held = false, shuttle = 0, jog = null, dialAcc = 0, taps = null, built = false, E = {};
  // the disc: the album or playlist the deck counts across and moves through (deck.js pickDisc)
  let disc = pickDisc({}), dt = discTimes([], -1), dtDur = 0, albumFor = { item: null, tracks: null };
  const seen = new WeakMap(), lenOf = t => +(t && t.duration) || seen.get(t) || 0;      // lengths the tags did not give, learned as tracks play
  // phase 2: the cues of the track on the deck, the one in use, and what the watcher looks after
  let cues = { 1: null, 2: null, 3: null }, cueKey = null, cueItem = null, active = null, editStop = false, loop = false, review = null, scan = null, lastStart = null;
  let lastPos = 0, watchItem = null, watcher = 0, holdT = 0, cueHeld = false, loadN = 0;
  const envs = new WeakMap();      // auto cue: a track's peak per CD frame, read once

  const say = (text, ms = 3000) => { msg = text; msgUntil = performance.now() + ms; };
  const legend = text => h('span', { class: 'dk-leg' }, text);
  const key = (label, attrs = {}, ...kids) => h('button', { class: 'dk-key', type: 'button', ...attrs }, ...kids, label);
  const led = () => h('i', { class: 'dk-led' });

  // ---- the panel switch: Standard or CD deck, kept in the settings
  function paintSwitch() {
    const on = chosen();
    switchEl.replaceChildren(h('span', { class: 'muted small' }, 'Panel'), h('div', { class: 'dk-seg', role: 'group', 'aria-label': 'Now playing panel' },
      h('button', { class: 'dk-segb' + (on ? '' : ' on'), type: 'button', 'aria-pressed': String(!on), onclick: () => choose('standard') }, 'Standard'),
      h('button', { class: 'dk-segb' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on), onclick: () => choose('cd') }, 'CD deck')));
  }
  function choose(v) { set({ nowPanel: v }); paintSwitch(); show(); }

  // ---- building the panel (once, the first time it is shown)
  function build() {
    built = true;
    E.cal = Array.from({ length: 20 }, (_, k) => h('button', { class: 'dk-cell', type: 'button', onclick: () => { const c = E.cal[k]._c; if (c?.has) { scan = null; review = null; applyAutoPause(); goDisc(c.i, 0, true); } } }));
    E.discLine = h('div', { class: 'dk-small' }); E.kind = h('div', { class: 'dk-small' }, 'TRACKS');
    E.cueCells = CUE_SLOTS.map(n => h('span', { class: 'dk-cell off' }, String(n)));
    E.top = Object.fromEntries(['ELAPSED', 'REMAIN', 'TOTAL REMAIN', 'TO CUE', 'DISC', 'EOM'].map(t => [t, legend(t)]));
    E.st = Object.fromEntries(['PLAY', 'PAUSE', 'SEARCH', 'RANDOM', 'REP 1', 'REP ALL', 'LOOP', 'AUTO PAUSE', 'REVIEW', 'SCAN'].map(t => [t, legend(t)]));
    E.tr = [digit('sm'), digit('sm'), digit('sm')]; E.ix = [digit('sm'), digit('sm')];
    E.time = [digit('lg'), digit('lg'), digit('lg'), digit('lg'), digit('lg'), digit('lg'), digit('lg')];
    E.msg = h('div', { class: 'dk-msg', 'aria-live': 'polite' });
    E.meters = [0, 1].map(() => METER_DB.map((_, j) => h('span', { class: 'dk-seg-m ' + meterZone(j) })));
    E.speed = h('span', { class: 'dk-speed' }); E.rangeTxt = h('span', { class: 'dk-small' }); E.lock = legend('KEY LOCK'); E.why = h('span', { class: 'dk-small' });
    const scale = METER_DB.map(d => h('span', {}, [-40, -16, -6, -3, 0].includes(d) ? String(Math.abs(d)) : ''));
    const disp = h('div', { class: 'dk-disp' },
      h('div', { class: 'dk-calw' }, E.kind, h('div', { class: 'dk-cal' }, ...E.cal), E.discLine,
        h('div', { class: 'dk-cues' }, h('span', { class: 'dk-small' }, 'CUE'), ...E.cueCells)),
      h('div', { class: 'dk-read' },
        h('div', { class: 'dk-legs' }, ...Object.values(E.top)),
        h('div', { class: 'dk-digits' },
          h('div', {}, h('div', { class: 'dk-small' }, 'TRACK'), h('div', { class: 'dk-row' }, ...E.tr.map(d => d.el))),
          h('div', {}, h('div', { class: 'dk-small' }, 'INDEX'), h('div', { class: 'dk-row' }, ...E.ix.map(d => d.el))),
          h('div', { class: 'dk-row dk-time' }, E.time[0].el, E.time[1].el, E.time[2].el, colon(), E.time[3].el, E.time[4].el, colon(), E.time[5].el, E.time[6].el)),
        h('div', { class: 'dk-legs' }, ...Object.values(E.st)), E.msg),
      h('div', { class: 'dk-met' },
        ...E.meters.map((segs, i) => h('div', { class: 'dk-mrow' }, h('span', { class: 'dk-small' }, i ? 'R' : 'L'), h('div', { class: 'dk-segs' }, ...segs))),
        h('div', { class: 'dk-scale' }, ...scale),
        h('div', { class: 'dk-speedrow' }, h('span', { class: 'dk-small' }, 'SPEED'), E.speed, E.rangeTxt),
        h('div', { class: 'dk-legs' }, E.lock, E.why)));

    // transport, cues, display and play modes, broadcast functions
    const hold = dir => ({ onpointerdown: () => { held = true; search = dir; searchAt = 0; say('SEARCH ' + SEARCH_X + '×'); }, onpointerup: endSearch, onpointerleave: () => { endSearch(); held = false; }, onpointercancel: () => { endSearch(); held = false; },
      onclick: () => { if (held) { held = false; return; } player.seek(player.pos() + dir * 5); } });      // a click without a hold (the keyboard) jumps 5 s
    E.play = key('Play', { class: 'dk-key dk-play', onclick: playPause }, h('span', { class: 'dk-ic' }));
    E.rep = key('Repeat', { onclick: cycleRepeat, 'aria-pressed': 'false' }, led());
    E.rnd = key('Random', { onclick: () => { player.setShuffle(!player.shuffle); say(player.shuffle ? 'RANDOM' : 'IN ORDER'); }, 'aria-pressed': 'false' }, led());
    E.tm = key('Elapsed', { onclick: nextTimeMode }, led());
    E.follow = key('Follow auto', { title: 'What the deck counts across and moves through, like the disc in a CD player: auto (the playlist you played, else the album), the album, the playlist, or the queue', onclick: () => { const f = FOLLOW[(FOLLOW.indexOf(S('deckFollow')) + 1) % FOLLOW.length] || 'auto'; set({ deckFollow: f }); say('FOLLOW ' + f.toUpperCase()); } }, led());
    E.disc = key('Disc time', { title: 'Count across the whole album, playlist or queue, as a CD player counts across the disc', onclick: () => set({ deckDisc: !S('deckDisc') }), 'aria-pressed': 'false' }, led());
    E.cue = Object.fromEntries(CUE_SLOTS.map(n => [n, cueKeyEl(n)]));
    E.edit = key('Edit stop', { title: 'The next cue key you press sets that cue\'s stop here', onclick: () => { editStop = !editStop; say(editStop ? 'EDIT STOP  PRESS A CUE KEY' : 'EDIT STOP OFF'); paintCues(); }, 'aria-pressed': 'false' }, led());
    E.last = key('Last cue', { title: 'Back to where play last started, paused', onclick: lastCue });
    E.loop = key('Loop', { title: 'Play the cue in use from its start to its stop, round and round', onclick: toggleLoop, 'aria-pressed': 'false' }, led());
    E.ap = key('Auto pause', { title: 'Pause at the cue\'s stop, and at the end of each track with the next one ready', onclick: () => { set({ deckAutoPause: !S('deckAutoPause') }); say(S('deckAutoPause') ? 'AUTO PAUSE' : 'CONTINUOUS PLAY'); }, 'aria-pressed': 'false' }, led());
    E.ac = key('Auto cue', { title: 'A new start cue moves to the first sound, a new stop cue to where the sound ends', onclick: () => { set({ deckAutoCue: !S('deckAutoCue') }); say(S('deckAutoCue') ? 'AUTO CUE ON' : 'AUTO CUE OFF'); }, 'aria-pressed': 'false' }, led());
    E.rs = key('Review start', { title: `Play ${REVIEW_START} s from the start cue, then back to it`, onclick: reviewStart });
    E.re = key('Review end', { title: 'Play the last seconds before the stop cue (3 s more for each press), then back to the start cue', onclick: reviewEnd });
    E.scan = key('Intro scan', { title: 'Play the first seconds of each track in turn; Play keeps playing the one you hear', onclick: toggleScan, 'aria-pressed': 'false' }, led());
    const left = h('div', { class: 'dk-left' },
      h('div', {}, h('div', { class: 'dk-zl' }, 'Transport'), h('div', { class: 'dk-keys' },
        key('', { 'aria-label': 'Stop (twice: back to the first track)', onclick: stop }, icon('stop')), key('', { 'aria-label': 'Previous track', onclick: () => step1(-1) }, icon('prev')),
        key('', { 'aria-label': 'Search back (hold)', ...hold(-1) }, icon('rew')), key('', { 'aria-label': 'Search forward (hold)', ...hold(1) }, icon('ff')),
        key('', { 'aria-label': 'Next track', onclick: () => step1(1) }, icon('next')), E.play)),
      h('div', {}, h('div', { class: 'dk-zl' }, 'Cues'), h('div', { class: 'dk-keys' }, ...Object.values(E.cue), E.edit, E.last)),
      h('div', {}, h('div', { class: 'dk-zl' }, 'Cue play'), h('div', { class: 'dk-modes' }, E.loop, E.ap, E.ac, E.scan, E.rs, E.re)),
      h('div', {}, h('div', { class: 'dk-zl' }, 'Display and play mode'), h('div', { class: 'dk-modes' }, E.tm, E.disc, E.rep, E.rnd, E.follow)));

    // keypad: track, then min, sec, frame
    const digitKey = n => key(String(n), { onclick: () => { entry = entryDigit(entry, String(n)); say(FIELD_MSG[FIELDS[entry.f]], 8000); } });
    const pad = h('div', { class: 'dk-padw' }, h('div', { class: 'dk-zl' }, 'Go to'), h('div', { class: 'dk-pad' },
      ...[7, 8, 9, 4, 5, 6, 1, 2, 3].map(digitKey),
      key('Time', { class: 'dk-key dk-sm', 'aria-label': 'Next field: track, minutes, seconds, frames', onclick: () => { entry = entryNext(entry); say(FIELD_MSG[FIELDS[entry.f]], 8000); } }),
      digitKey(0), key('Clear', { class: 'dk-key dk-sm', onclick: () => { entry = null; say('CLEAR'); } })),
    key('Enter', { class: 'dk-key dk-wide', onclick: enter }));

    // jog: drag (dial or shuttle), mouse wheel and arrow keys step one frame
    E.wheel = svg('svg', { viewBox: '0 0 200 200', class: 'dk-wheelsvg', 'aria-hidden': 'true' }, svg('circle', { cx: 100, cy: 100, r: 78, class: 'dk-w1' }), svg('circle', { cx: 100, cy: 100, r: 30, class: 'dk-w2' }), svg('circle', { cx: 100, cy: 44, r: 11, class: 'dk-w3' }),
      ...[0, 45, 90, 135, 180, 225, 270, 315].map(a => svg('circle', { cx: 100 + 92 * Math.sin(a * Math.PI / 180), cy: 100 - 92 * Math.cos(a * Math.PI / 180), r: 3, class: 'dk-w4' })));
    const jogBtn = h('button', { class: 'dk-jog', type: 'button', 'aria-label': 'Jog wheel. Left and right arrows move one frame; with Shift, one second.', onpointerdown: jogDown, onpointermove: jogMove, onpointerup: jogUp, onpointercancel: jogUp, onwheel: jogWheel, onkeydown: jogKey }, E.wheel);
    E.dial = key('Dial', { onclick: () => set({ deckJog: 'dial' }) }); E.shut = key('Shuttle', { onclick: () => set({ deckJog: 'shuttle' }) });
    E.slow = key('1 s a turn', { onclick: () => set({ deckJogFast: false }) }); E.fast = key('30 s a turn', { onclick: () => set({ deckJogFast: true }) });
    const jogW = h('div', { class: 'dk-jogw' }, h('div', { class: 'dk-zl' }, 'Jog'), jogBtn, h('div', { class: 'dk-two' }, E.dial, E.shut), h('div', { class: 'dk-two' }, E.slow, E.fast));

    // varispeed
    E.slider = h('input', { type: 'range', class: 'dk-slider', 'aria-label': 'Speed, percent', oninput: e => setPct(+e.target.value), onkeydown: e => e.stopPropagation() });
    E.smax = h('span'); E.smin = h('span');
    E.ranges = RANGES.map(r => key(r >= 50 ? 'Wide' : '±' + r, { class: 'dk-key dk-sm', onclick: () => { set({ deckRange: r }); setPct(clampSpeed(pctOf(player.speed), r)); } }));
    E.lockKey = key('Key lock', { onclick: () => { player.setKeyLock(!player.keyLock); say(player.keyLock ? 'KEY LOCK  THE PITCH STAYS' : 'KEY LOCK OFF  SPEED MOVES THE PITCH'); } });
    const speedW = h('div', { class: 'dk-speedw' }, h('div', { class: 'dk-zl' }, 'Varispeed'),
      h('div', { class: 'dk-sl' }, E.slider, h('div', { class: 'dk-slab' }, E.smax, h('span', {}, '0'), E.smin)),
      h('div', { class: 'dk-two' }, ...E.ranges), E.lockKey, key('Reset to 0', { onclick: () => { setPct(0); say('SPEED ±0.0%'); } }));

    E.look = h('select', { 'aria-label': 'Display color', onchange: e => set({ deckLed: e.target.value }) }, ...Object.entries(LEDS).map(([k, l]) => h('option', { value: k }, l)));
    E.acDb = h('select', { 'aria-label': 'Auto cue level', onchange: e => set({ deckAutoCueDb: +e.target.value }) }, ...AUTO_CUE_DB.map(d => h('option', { value: d }, `${d} dB`)));
    root.replaceChildren(h('div', { class: 'dk-face' }, disp, h('div', { class: 'dk-ctl' }, left, pad, jogW, speedW)),
      h('div', { class: 'dk-foot' }, h('label', { class: 'muted small' }, 'Display ', E.look), h('label', { class: 'muted small' }, 'Auto cue level ', E.acDb),
        h('span', { class: 'muted small' }, 'The deck changes playback only: speed, key lock and where you are. Cues are kept as notes on the timeline. Rips and recordings never pass through it.')));
    paintControls();
  }

  // ---- actions
  function playPause() {
    if (!player.item) { say('NOTHING LOADED  PLAY SOMETHING FROM THE LIBRARY'); return; }
    if (scan) { scan = null; applyAutoPause(); say('PLAY'); if (!player.playing) player.play(); return; }      // Play during a scan keeps the track you hear
    if (!player.playing) lastStart = player.pos(); review = null; player.toggle();
  }
  async function stop() {
    if (!player.item) return; scan = null; review = null; applyAutoPause();
    if (player.playing || player.pos() > 0.05) { player.pause(); player.seek(0); say('STOP'); return; }
    if (disc.index > 0) { await goDisc(0, 0, false); say(`STOP  TRACK ${String(trackNo(disc, 0)).padStart(2, '0')}`); }      // pressed again: back to the first track, stopped
  }
  function endSearch() { if (search) { search = 0; say(''); } }
  function cycleRepeat() { const next = { off: 'one', one: 'all', all: 'off' }[player.repeat] || 'off'; player.setRepeat(next); say({ off: 'REPEAT OFF', one: 'REPEAT 1', all: 'REPEAT ALL' }[next]); }
  function nextTimeMode() { let i = TIME_MODES.indexOf(mode()); do { i = (i + 1) % TIME_MODES.length; } while (TIME_MODES[i] === 'cue' && stopNow() == null); set({ deckTime: TIME_MODES[i] }); }
  async function enter() {
    if (!entry) { playPause(); return; }
    const d = disc, tg = entryTarget(entry, { index: d.index, count: d.tracks.length, durOf: i => lenOf(d.tracks[i]) || (i === d.index ? player.dur() : 0), place: n => placeOf(d, n), numberOf: i => trackNo(d, i) }); entry = null;
    if (tg.error) { say(tg.error.toUpperCase()); return; }
    const [m, s, f] = timecode(tg.at); say(`GO TO ${String(trackNo(d, tg.index)).padStart(2, '0')}  ${m}:${s}:${f}`); scan = null; review = null; applyAutoPause(); lastStart = tg.at;
    await goDisc(tg.index, tg.at, true);
  }
  function setPct(pct) {
    if (!player.speedOk()) { say(player.dj ? 'DJ MODE SETS EACH DECK\'S TEMPO' : 'A STEM SET PLAYS AT NORMAL SPEED'); paintControls(); return; }
    const v = clampSpeed(pct, range()); player.setSpeed(1 + v / 100); say('SPEED ' + speedText(v, range()), 1500);
  }

  // ---- the disc: the album or playlist being played (or the queue). Its keys move through it; a track the queue does not
  // hold is brought in the way Play works in Settings → Playing: the disc becomes the queue, or (when you build the queue
  // yourself) the track goes in after this one.
  function computeDisc() {
    const it = player.item, was = disc;
    if (albumFor.item !== it) albumFor = { item: it, tracks: it ? albumOf(it) : null };
    disc = pickDisc({ follow: S('deckFollow'), item: it, queue: player.queue, index: player.index, from: player.from, album: albumFor.tracks });
    dtDur = player.dur(); if (it && dtDur > 0) seen.set(it, dtDur); dt = discTimes(disc.tracks, disc.index, dtDur, lenOf);
    if (built && it && was.item !== undefined && (disc.kind !== was.kind || disc.name !== was.name || disc.disc !== was.disc)) say(discName(), 2500);
    disc.item = it;
  }
  const discName = () => [KIND[disc.kind], disc.name.toUpperCase(), disc.discs > 1 ? 'DISC ' + disc.disc : ''].filter(Boolean).join('  ');
  const isQueue = () => disc.kind === 'queue' || (disc.tracks.length === player.queue.length && disc.tracks.every((t, i) => t === player.queue[i]));
  async function goDisc(i, at = 0, play = true) {
    const d = disc, t = d.tracks[i]; if (!t) return false;
    if (t === player.item) { player.seek(at); if (play) player.play(); else player.pause(); return true; }
    let j = player.queue.indexOf(t);
    if (j < 0) {
      if (S('playModel') === 'queue') { player.enqueue([t], true); j = player.queue.indexOf(t, Math.max(0, player.index)); }
      else { const ok = await player.loadList(d.tracks, i, at, d.kind === 'playlist' ? player.from : null); if (ok && play) player.play(); return ok; }
    }
    const ok = await player.cue(j, at); if (ok && play) player.play(); return ok;
  }
  // previous and next, on the disc (when the disc is the queue, the player's own, so shuffle and repeat work as always)
  async function step1(dir) {
    if (!player.item) return; scan = null; review = null; applyAutoPause();
    if (isQueue()) { if (dir > 0) player.next(); else player.prev(); return; }
    if (dir < 0 && (player.pos() > 3 || disc.index <= 0)) { player.seek(0); return; }
    let i = disc.index + dir; if (i >= disc.tracks.length) { if (player.repeat !== 'all') { say('LAST TRACK'); return; } i = 0; }
    await goDisc(i, 0, player.playing);
  }

  // ---- cues: three per track, kept as timeline notes (notes.js), so they show on the timeline and travel with the notes
  const stopNow = () => { const c = active && cues[active]; return c && c.to != null ? c.to : null; };
  function cueKeyEl(n) {
    const end = () => clearTimeout(holdT);
    return key(`Cue ${n}`, { title: `Cue ${n}: press to set its start here, or to go to it when it is set. Hold (or Shift-click) to clear it.`, 'aria-pressed': 'false',
      onpointerdown: () => { end(); cueHeld = false; holdT = setTimeout(() => { cueHeld = true; clearCue(n); }, HOLD_MS); }, onpointerup: end, onpointerleave: end, onpointercancel: end,
      onclick: e => { if (cueHeld) { cueHeld = false; return; } if (e.shiftKey) clearCue(n); else pressCue(n); } }, led());
  }
  async function loadCues() {
    const it = player.item, k = it ? keyOf(it) : null, n = ++loadN; cueItem = it; cueKey = k;      // (only the newest load applies: setting a cue changes the notes twice)
    if (!k) { cues = { 1: null, 2: null, 3: null }; paintCues(); return; }
    let rec; try { rec = await notes.get(k); } catch { return; }
    if (n !== loadN) return; cues = cueSlots(rec.notes); if (active && !cues[active]) active = null; paintCues();
  }
  async function removeSlot(k, n) { const rec = await notes.get(k); for (const x of rec.notes.filter(x => x.kind === CUE_KIND && x.slot === n)) await notes.removeNote(k, x.id); }
  async function clearCue(n) {
    const k = cueKey; if (!k || !cues[n]) return; await removeSlot(k, n); if (cueKey !== k) return;
    cues[n] = null; if (active === n) { active = null; loop = false; } say(`CUE ${n} CLEARED`); paintCues();
  }
  // auto cue: snap to the sound, read from the decoded track (a deck may already hold it) → seconds, or null if the track changed
  async function snap(at, dir) {
    if (!S('deckAutoCue')) return at;
    const it = player.item; let env = envs.get(it);
    if (!env) {
      let buf = [player.A, player.B].find(d => d.item === it && d.buf)?.buf;
      if (!buf) {
        if (!decodable(it, player.dur())) { say('AUTO CUE  THE TRACK IS TOO LONG TO READ'); return at; }
        say('AUTO CUE  READING THE TRACK', 20000);
        try { buf = await decodeItem(player.ctx, it); } catch { say('AUTO CUE  THE TRACK COULD NOT BE READ'); return at; }
      }
      env = envelope([0, 1].slice(0, buf.numberOfChannels).map(c => buf.getChannelData(c)), buf.sampleRate); envs.set(it, env);
      if (player.item !== it) return null;
    }
    return findSound(env, at, AUTO_CUE_DB.includes(S('deckAutoCueDb')) ? S('deckAutoCueDb') : DEFAULT_AUTO_CUE_DB, dir) ?? at;
  }
  async function pressCue(n) {
    const it = player.item, k = cueKey; if (!it || !k) { say('NOTHING LOADED'); return; }
    const c = cues[n], pos = player.pos();
    if (editStop) {
      editStop = false; paintCues(); if (!c) { say(`CUE ${n} HAS NO START YET`); return; }
      const to = await snap(pos, -1); if (to == null || cueKey !== k) return;
      if (to <= c.at + 0.05) { say('A STOP CUE GOES AFTER ITS START'); return; }
      await notes.editNote(k, c.id, { to }); if (cueKey !== k) return; cues[n] = { ...c, to }; active = n; say(`CUE ${n} STOP  ${tc(to)}`); paintCues(); return;
    }
    if (!c) {
      const at = await snap(pos, 1); if (at == null || cueKey !== k) return;
      await removeSlot(k, n); const note = await notes.addNote(k, { text: `Cue ${n}`, at, kind: CUE_KIND, slot: n }); if (cueKey !== k) return;
      cues[n] = note; active = n; say(`CUE ${n} SET  ${tc(at)}`); paintCues(); return;
    }
    active = n; review = null; scan = null; applyAutoPause(); lastStart = c.at; player.seek(c.at); lastPos = c.at; say(`CUE ${n}  ${tc(c.at)}`); paintCues();
  }
  function lastCue() {
    if (lastStart == null || !player.item) { say('NO LAST CUE YET'); return; }
    scan = null; review = null; applyAutoPause(); player.pause(); player.seek(lastStart); lastPos = lastStart; say('LAST CUE  ' + tc(lastStart));
  }
  function toggleLoop() {
    if (!loop && stopNow() == null) { say('LOOP NEEDS A CUE WITH A STOP'); return; }
    loop = !loop; say(loop ? `LOOP  CUE ${active}` : 'LOOP OFF'); paintCues();
  }
  function reviewStart() {
    if (!player.item) return; const c = active && cues[active], at = c ? c.at : 0, dur = player.dur();
    scan = null; applyAutoPause(); review = { kind: 'start', until: Math.min(at + REVIEW_START, dur ? dur - 0.05 : Infinity), back: at, t0: performance.now() };
    player.seek(at); lastPos = at; player.play(); say('REVIEW START');
  }
  function reviewEnd() {
    if (!player.item) return; const c = active && cues[active], dur = player.dur(), stopAt = c && c.to != null ? c.to : dur; if (!stopAt) return;
    const presses = review?.kind === 'end' ? review.presses + 1 : 1, back = c ? c.at : 0, from = reviewEndFrom(stopAt, presses, back);
    scan = null; applyAutoPause(); review = { kind: 'end', presses, until: Math.min(stopAt, dur ? dur - 0.05 : Infinity), back, t0: performance.now() };
    player.seek(from); lastPos = from; player.play(); say(`REVIEW END  ${Math.round(stopAt - from)} S`);
  }
  function toggleScan() {
    if (scan) { scan = null; applyAutoPause(); say('SCAN OFF'); paintCues(); return; }
    if (!player.item) { say('NOTHING LOADED'); return; }
    review = null; scan = { first: disc.index, idle: performance.now() }; applyAutoPause(); player.seek(0); lastPos = 0; player.play(); say('INTRO SCAN'); paintCues();
  }
  // Auto pause is the player's (it cues the next track at the end of one); the deck turns it on only while the deck is the
  // panel and no intro scan runs.
  function applyAutoPause() { const want = !!S('deckAutoPause') && chosen() && !scan; if (player.autoPause !== want) player.setAutoPause(want); }

  // ---- the watcher: loops, stops at the stop cue, reviews and the intro scan, checked every 40 ms while the deck is the panel
  function watch() {
    const it = player.item, pos = player.pos(), prev = lastPos, now = performance.now(); lastPos = pos;
    if (it !== watchItem) { watchItem = it; review = null; return; }
    if (!it) return; const playing = player.playing, c = active ? cues[active] : null;
    if (review) {
      if (!playing && now - review.t0 > 400) review = null;      // paused by hand
      else if (pos >= review.until) { const b = review.back; review = null; player.pause(); player.seek(b); lastPos = b; say('REVIEW DONE  BACK TO THE CUE'); return; }
    }
    if (c && c.to != null && playing && !review && crossed(prev, pos, c.to)) {
      if (loop) { player.seek(c.at); lastPos = c.at; return; }
      if (S('deckAutoPause')) { player.pause(); player.seek(c.to); lastPos = c.to; say(`AUTO PAUSE  CUE ${active} STOP`); return; }
    }
    if (scan) {
      if (playing) scan.idle = now; else if (now - scan.idle > 1500) { scan = null; applyAutoPause(); return; }      // stopped by hand
      if (!playing) return; const next = disc.index + 1 < disc.tracks.length ? disc.index + 1 : null, st = scanStep({ pos, next, first: scan.first });
      if (st === 'next') { lastPos = 0; goDisc(next, 0, true); } else if (st === 'done') { scan = null; applyAutoPause(); player.pause(); say('SCAN DONE'); }
    }
  }
  function watching(on) { if (on && !watcher) watcher = setInterval(watch, WATCH_MS); else if (!on && watcher) { clearInterval(watcher); watcher = 0; loop = false; review = null; scan = null; } applyAutoPause(); }

  // jog
  const angle = (e, j) => Math.atan2(e.clientY - j.cy, e.clientX - j.cx) * 180 / Math.PI;
  function jogDown(e) { const r = e.currentTarget.getBoundingClientRect(); jog = { cx: r.left + r.width / 2, cy: r.top + r.height / 2, rot: jog?.rot || 0 }; jog.a = angle(e, jog); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* old webview */ } }
  function jogMove(e) {
    if (!jog || jog.a == null) return; const a = angle(e, jog); let d = a - jog.a; if (d > 180) d -= 360; if (d < -180) d += 360; jog.a = a;
    if (S('deckJog') === 'shuttle') { shuttle = Math.max(-150, Math.min(150, shuttle + d)); spin(shuttle); }
    else { dialAcc += d / 360 * (S('deckJogFast') ? 30 : 1); jog.rot += d; spin(jog.rot); }
  }
  function jogUp() { if (jog) jog.a = null; if (S('deckJog') === 'shuttle') { shuttle = 0; spin(0); } }
  function jogWheel(e) { e.preventDefault(); step((e.deltaY > 0 ? 1 : -1) / 75); }
  function jogKey(e) { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); e.stopPropagation(); step((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 75)); }
  function step(sec) { if (!player.item) return; player.seek(Math.max(0, Math.min((player.dur() || Infinity) - 0.01, player.pos() + sec))); lastPos = player.pos(); jogRot(sec > 0 ? 4 : -4); }
  function jogRot(d) { jog = jog || { rot: 0 }; jog.rot = (jog.rot || 0) + d; spin(jog.rot); }
  const spin = deg => { E.wheel.style.transform = `rotate(${deg.toFixed(1)}deg)`; };

  // ---- painting
  const on = (b, v) => { b.classList.toggle('on', !!v); b.setAttribute('aria-pressed', String(!!v)); };
  function paintCues() {
    if (!built) return;
    CUE_SLOTS.forEach((n, i) => { const c = cues[n]; on(E.cue[n], !!c); E.cueCells[i].className = 'dk-cell' + (c ? '' : ' off') + (active === n && c ? ' cur' : '') + (c && c.to != null ? ' stop' : ''); E.cueCells[i].title = c ? `Cue ${n}: ${tc(c.at)}${c.to != null ? ' to ' + tc(c.to) : ''}` : `Cue ${n}: not set`; });
    on(E.edit, editStop); on(E.loop, loop); on(E.scan, !!scan); on(E.ap, S('deckAutoPause')); on(E.ac, S('deckAutoCue'));
    E.acDb.value = String(AUTO_CUE_DB.includes(S('deckAutoCueDb')) ? S('deckAutoCueDb') : DEFAULT_AUTO_CUE_DB);
  }
  function paintControls() {
    if (!built) return; const r = range(), lim = rangeLimits(r), ok = player.speedOk();
    Object.assign(E.slider, { min: lim.min, max: lim.max, step: lim.step, disabled: !ok }); E.slider.value = pctOf(player.speed);
    E.smax.textContent = r >= 50 ? '150%' : '+' + r; E.smin.textContent = r >= 50 ? '50%' : '−' + r;
    E.ranges.forEach((b, i) => on(b, RANGES[i] === r));
    on(E.lockKey, player.keyLock); on(E.dial, S('deckJog') !== 'shuttle'); on(E.shut, S('deckJog') === 'shuttle'); on(E.slow, !S('deckJogFast')); on(E.fast, !!S('deckJogFast'));
    on(E.rep, player.repeat !== 'off'); E.rep.lastChild.textContent = { off: 'Repeat', one: 'Repeat 1', all: 'Repeat all' }[player.repeat] || 'Repeat';
    on(E.rnd, player.shuffle); on(E.disc, S('deckDisc')); E.follow.lastChild.textContent = 'Follow ' + (FOLLOW.includes(S('deckFollow')) ? S('deckFollow') : 'auto'); E.follow.classList.toggle('on', FOLLOW.includes(S('deckFollow')) && S('deckFollow') !== 'auto'); E.tm.lastChild.textContent = TIME_LABEL[mode()]; E.tm.classList.toggle('on', mode() !== 'elapsed');
    E.play.lastChild.textContent = player.playing ? 'Pause' : 'Play'; E.play.firstChild.replaceChildren(icon(player.playing ? 'pause' : 'play'));
    root.dataset.led = LEDS[S('deckLed')] ? S('deckLed') : 'amber'; E.look.value = root.dataset.led;
    const g = grid(disc.index, disc.tracks.length, 20, i => trackNo(disc, i)); g.forEach((c, i) => { const el = E.cal[i]; el._c = c; el.textContent = String(c.n).padStart(2, '0'); el.className = 'dk-cell' + (c.has ? '' : ' off') + (c.current ? ' cur' : c.played ? ' played' : ''); el.disabled = !c.has; el.setAttribute('aria-label', c.has ? `Track ${c.n}: ${disc.tracks[c.i]?.title || ''}` : 'No track'); });
    E.kind.textContent = KIND[disc.kind] + (disc.discs > 1 ? ' · DISC ' + disc.disc : ''); E.kind.title = disc.name;
    E.rangeTxt.textContent = r >= 50 ? '50–150%' : '±' + r + '%'; E.why.textContent = player.dj ? 'DJ MODE' : !ok ? 'STEMS AT 1×' : '';
    paintCues(); paintChip();
  }
  function paintChip() {
    if (!chip) return; const pct = pctOf(player.speed); chip.hidden = !pct || !player.speedOk();      // (DJ mode and stems play at their own speed)
    chip.textContent = speedText(pct, range()) + (player.keyLock ? ' lock' : ''); chip.title = `Deck speed ${speedText(pct, range())}${player.keyLock ? ', key lock on' : ''}. Click to go back to normal speed.`;
  }
  function frame(now) {
    const it = player.item, dur = player.dur() || +(it?.duration) || 0, pos = player.pos(), playing = player.playing, blink = Math.floor(now / 400) % 2 === 0;
    // search and shuttle move the position from here, on the frame clock
    if (search && now - searchAt > SEARCH_STEP * 1000) { searchAt = now; player.seek(Math.max(0, pos + search * SEARCH_STEP * SEARCH_X)); }
    if (shuttle && Math.abs(shuttle) > 20 && now - searchAt > 100) { searchAt = now; const d = (Math.abs(shuttle) - 20) / 130; player.seek(Math.max(0, pos + Math.sign(shuttle) * d * d * SHUTTLE_MAX * 0.1)); }
    if (dialAcc && it) { player.seek(Math.max(0, Math.min(dur ? dur - 0.01 : Infinity, pos + dialAcc))); dialAcc = 0; }
    // the display
    if (player.dur() !== dtDur) { dtDur = player.dur(); if (it && dtDur > 0) seen.set(it, dtDur); dt = discTimes(disc.tracks, disc.index, dtDur, lenOf); }      // (the current track's length arrives when it has loaded)
    const m = mode(), dsc = !!S('deckDisc'), stopAt = stopNow(), toCue = m === 'cue' && stopAt != null, st = shownTime({ pos, dur, mode: m, disc: dsc, before: dt.before, total: dt.total, stop: stopAt }), warn = eom({ pos, dur, playing, stop: stopAt }), lit = !warn || blink;
    const blank = !toCue && (m === 'total' || (dsc && m === 'remain') ? dt.unknown : dsc && m === 'elapsed' ? dt.unknownBefore : false);      // a length is missing: dashes, not a wrong time
    let tr = it ? String(trackNo(disc, disc.index)).padStart(2, '0') : '--', t = it && !blank ? timecode(st.secs) : ['--', '--', '--'], sign = st.minus && it && !blank ? '-' : ' ';
    const fOn = k => !entry || FIELDS[entry.f] !== k || blink;
    if (entry) { tr = entry.v[0].padStart(2, ' '); t = [1, 2, 3].map(k => entry.v[k].padStart(2, ' ')); sign = ' '; }
    E.tr[0].el.style.display = tr.length > 2 ? '' : 'none'; const tr3 = tr.padStart(3, ' ');
    E.tr.forEach((d, i) => setDigit(d, tr3[i], fOn('track')));
    setDigit(E.ix[0], it ? '0' : '-'); setDigit(E.ix[1], it ? '1' : '-');
    setDigit(E.time[0], sign, lit); [['min', 0], ['sec', 1], ['frame', 2]].forEach(([k, i]) => { setDigit(E.time[1 + i * 2], t[i][0], lit && fOn(k)); setDigit(E.time[2 + i * 2], t[i][1], lit && fOn(k)); });
    const L = (el, v) => el.classList.toggle('on', !!v);
    L(E.top.ELAPSED, m === 'elapsed'); L(E.top.REMAIN, m === 'remain' || (m === 'cue' && !toCue)); L(E.top['TOTAL REMAIN'], m === 'total'); L(E.top['TO CUE'], toCue); L(E.top.DISC, S('deckDisc')); L(E.top.EOM, warn && blink);
    L(E.st.PLAY, playing); L(E.st.PAUSE, it && !playing); L(E.st.SEARCH, search || Math.abs(shuttle) > 20); L(E.st.RANDOM, player.shuffle); L(E.st['REP 1'], player.repeat === 'one'); L(E.st['REP ALL'], player.repeat === 'all');
    L(E.st.LOOP, loop); L(E.st['AUTO PAUSE'], S('deckAutoPause')); L(E.st.REVIEW, review); L(E.st.SCAN, scan);
    L(E.lock, player.keyLock);
    const [dm, ds] = dt.unknownBefore ? ['--', '--'] : timecode(dt.before + pos), [tm, ts] = dt.unknown ? ['--', '--'] : timecode(dt.total); E.discLine.textContent = it ? `${KIND[disc.kind]} ${dm}:${ds} / ${tm}:${ts}` : 'NO DISC';
    E.speed.textContent = speedText(pctOf(player.speed), range());
    const text = now < msgUntil && msg ? msg : it ? [it.title, it.artist].filter(Boolean).join(' · ').toUpperCase() : 'NOTHING LOADED';
    if (E.msg.textContent !== text) E.msg.textContent = text;
    meters();
  }
  // ---- level meters: the player's mix before the volume, peak per channel
  function meters() {
    if (!taps) {
      const ctx = player.ctx, up = ctx.createGain(); up.channelCount = 2; up.channelCountMode = 'explicit'; up.channelInterpretation = 'speakers';      // a mono file shows on both
      const split = ctx.createChannelSplitter(2); player.out.connect(up); up.connect(split);
      taps = { peak: [-Infinity, -Infinity], buf: new Float32Array(1024), an: [0, 1].map(i => { const a = ctx.createAnalyser(); a.fftSize = 1024; split.connect(a, i); return a; }) };
    }
    taps.an.forEach((a, i) => {
      a.getFloatTimeDomainData(taps.buf); let pk = 0; for (const v of taps.buf) { const x = v < 0 ? -v : v; if (x > pk) pk = x; }
      const db = player.playing ? toDb(pk) : -Infinity; taps.peak[i] = Math.max(db, taps.peak[i] - 0.4);
      const { lit, hold } = meterLit(db, taps.peak[i]); E.meters[i].forEach((s, j) => s.classList.toggle('on', j < lit || j === hold));
    });
  }

  // ---- showing it: drawn every frame only while it is on screen; the watcher runs while the deck is the panel
  let raf = 0;
  const loopFrame = now => { raf = 0; if (!root.hidden && isShown()) { frame(now); raf = requestAnimationFrame(loopFrame); } };
  function show() {
    const yes = chosen(); root.hidden = !yes; if (yes && !built) build(); if (yes) paintControls(); if (yes && !raf && isShown()) raf = requestAnimationFrame(loopFrame);
    watching(yes);
  }
  player.addEventListener('change', () => {
    if (player.item !== cueItem) { active = null; loop = false; editStop = false; loadCues(); }
    computeDisc(); if (built) paintControls(); else paintChip();
  });
  notes?.addEventListener('change', e => { if (cueKey && e.detail === cueKey) loadCues(); });
  if (chip) chip.onclick = () => { player.setSpeed(1); };
  computeDisc(); paintSwitch(); show(); paintChip(); loadCues();
  return { show, settingsChanged: () => { applyAutoPause(); if (built) paintControls(); }, _entry: () => entry, _cues: () => ({ cues, active, loop, review: !!review, scan: !!scan, key: cueKey }), _disc: () => ({ kind: disc.kind, name: disc.name, index: disc.index, count: disc.tracks.length, no: disc.index >= 0 ? trackNo(disc, disc.index) : null, ...dt }) };
}
