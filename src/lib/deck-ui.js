// The CD deck on Now playing (docs/plugins/DECKS.md): a front panel over the player for any track, modeled on broadcast CD
// players (Studer D730, Technics SL-P1200) with the one-line display of a modern one. It changes playback only: speed, key
// lock and where you are. The pure parts (time code, keypad, grid, meter) are in deck.js.
import { SEGMENTS, SEG, TIME_MODES, LEDS, RANGES, DEFAULT_RANGE, METER_DB, FIELDS, timecode, shownTime, eom, queueTimes, entryDigit, entryNext, entryTarget, grid, rangeLimits, clampSpeed, speedText, pctOf, toDb, meterLit, meterZone } from './deck.js';

const NS = 'http://www.w3.org/2000/svg';
const POLY = { a: '7,1 23,1 26,4 23,7 7,7 4,4', b: '27,6 30,9 30,21 27,24 24,21 24,9', c: '27,28 30,31 30,43 27,46 24,43 24,31', d: '7,45 23,45 26,48 23,51 7,51 4,48', e: '3,28 6,31 6,43 3,46 0,43 0,31', f: '3,6 6,9 6,21 3,24 0,21 0,9', g: '7,23 23,23 26,26 23,29 7,29 4,26' };
const FIELD_MSG = { track: 'ENTER TRACK', min: 'ENTER MINUTES', sec: 'ENTER SECONDS', frame: 'ENTER FRAMES' };
const ICON = { stop: 'M4 4h8v8H4z', prev: 'M3 3h2v10H3z M13 3v10L6 8z', rew: 'M8 3v10L2 8z M14 3v10L8 8z', ff: 'M2 3v10l6-5z M8 3v10l6-5z', next: 'M11 3h2v10h-2z M3 3v10l7-5z', play: 'M5 3v10l8-5z', pause: 'M4 3h3v10H4z M9 3h3v10H9z' };
const SEARCH_STEP = 0.12, SEARCH_X = 8, SHUTTLE_MAX = 32;       // search: 8× in 120 ms seeks (Technics' fast search); shuttle up to 32×

function svg(tag, attrs = {}, ...kids) { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.append(...kids); return e; }
const icon = name => svg('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' }, svg('path', { d: ICON[name], fill: 'currentColor' }));
function digit(cls) { const el = svg('svg', { viewBox: '0 0 30 52', class: 'dk-dig ' + cls, 'aria-hidden': 'true' }), segs = {}; for (const k of SEGMENTS) el.append(segs[k] = svg('polygon', { points: POLY[k] })); return { el, segs, cur: null }; }
function setDigit(d, ch, on = true) { const lit = on ? SEG[ch] ?? '' : ''; if (d.cur === lit) return; d.cur = lit; for (const k of SEGMENTS) d.segs[k].classList.toggle('on', lit.includes(k)); }
const colon = () => svg('svg', { viewBox: '0 0 10 52', class: 'dk-colon', 'aria-hidden': 'true' }, svg('circle', { cx: 5, cy: 17, r: 3 }), svg('circle', { cx: 5, cy: 37, r: 3 }));

export function initDeck({ player, h, settings, onSettings, isShown, root, switchEl, chip }) {
  const S = k => settings[k], set = patch => { onSettings(patch); if (built) paintControls(); };
  const range = () => (RANGES.includes(S('deckRange')) ? S('deckRange') : DEFAULT_RANGE), mode = () => (TIME_MODES.includes(S('deckTime')) ? S('deckTime') : 'elapsed');
  let entry = null, msg = '', msgUntil = 0, search = 0, searchAt = 0, held = false, shuttle = 0, jog = null, dialAcc = 0, taps = null, qt = { before: 0, total: 0 }, built = false, E = {};

  const say = (text, ms = 3000) => { msg = text; msgUntil = performance.now() + ms; };
  const legend = text => h('span', { class: 'dk-leg' }, text);
  const key = (label, attrs = {}, ...kids) => h('button', { class: 'dk-key', type: 'button', ...attrs }, ...kids, label);

  // ---- the panel switch: Standard or CD deck, kept in the settings
  function paintSwitch() {
    const on = S('nowPanel') === 'cd';
    switchEl.replaceChildren(h('span', { class: 'muted small' }, 'Panel'), h('div', { class: 'dk-seg', role: 'group', 'aria-label': 'Now playing panel' },
      h('button', { class: 'dk-segb' + (on ? '' : ' on'), type: 'button', 'aria-pressed': String(!on), onclick: () => choose('standard') }, 'Standard'),
      h('button', { class: 'dk-segb' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on), onclick: () => choose('cd') }, 'CD deck')));
  }
  function choose(v) { set({ nowPanel: v }); paintSwitch(); show(); }

  // ---- building the panel (once, the first time it is shown)
  function build() {
    built = true;
    E.cal = Array.from({ length: 20 }, () => h('span', { class: 'dk-cell' })); E.discLine = h('div', { class: 'dk-small' });
    E.top = Object.fromEntries(['ELAPSED', 'REMAIN', 'TOTAL REMAIN', 'DISC', 'EOM'].map(t => [t, legend(t)]));
    E.st = Object.fromEntries(['PLAY', 'PAUSE', 'SEARCH', 'RANDOM', 'REP 1', 'REP ALL'].map(t => [t, legend(t)]));
    E.tr = [digit('sm'), digit('sm'), digit('sm')]; E.ix = [digit('sm'), digit('sm')];
    E.time = [digit('lg'), digit('lg'), digit('lg'), digit('lg'), digit('lg'), digit('lg'), digit('lg')];
    E.msg = h('div', { class: 'dk-msg', 'aria-live': 'polite' });
    E.meters = [0, 1].map(() => METER_DB.map((_, j) => h('span', { class: 'dk-seg-m ' + meterZone(j) })));
    E.speed = h('span', { class: 'dk-speed' }); E.rangeTxt = h('span', { class: 'dk-small' }); E.lock = legend('KEY LOCK'); E.why = h('span', { class: 'dk-small' });
    const scale = METER_DB.map(d => h('span', {}, [-40, -16, -6, -3, 0].includes(d) ? String(Math.abs(d)) : ''));
    const disp = h('div', { class: 'dk-disp' },
      h('div', { class: 'dk-calw' }, h('div', { class: 'dk-small' }, 'TRACKS'), h('div', { class: 'dk-cal' }, ...E.cal), E.discLine),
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

    // transport, display and play modes
    const hold = dir => ({ onpointerdown: () => { held = true; search = dir; searchAt = 0; say('SEARCH ' + SEARCH_X + '×'); }, onpointerup: endSearch, onpointerleave: () => { endSearch(); held = false; }, onpointercancel: () => { endSearch(); held = false; },
      onclick: () => { if (held) { held = false; return; } player.seek(player.pos() + dir * 5); } });      // a click without a hold (the keyboard) jumps 5 s
    E.play = key('Play', { class: 'dk-key dk-play', onclick: playPause }, h('span', { class: 'dk-ic' }));
    E.rep = key('Repeat', { onclick: cycleRepeat, 'aria-pressed': 'false' }, h('i', { class: 'dk-led' }));
    E.rnd = key('Random', { onclick: () => { player.setShuffle(!player.shuffle); say(player.shuffle ? 'RANDOM' : 'IN ORDER'); }, 'aria-pressed': 'false' }, h('i', { class: 'dk-led' }));
    E.tm = key('Elapsed', { onclick: () => { const m = TIME_MODES[(TIME_MODES.indexOf(mode()) + 1) % TIME_MODES.length]; set({ deckTime: m }); } }, h('i', { class: 'dk-led' }));
    E.disc = key('Disc time', { title: 'Count across the whole queue, as a CD player counts across the disc', onclick: () => set({ deckDisc: !S('deckDisc') }), 'aria-pressed': 'false' }, h('i', { class: 'dk-led' }));
    const left = h('div', { class: 'dk-left' },
      h('div', {}, h('div', { class: 'dk-zl' }, 'Transport'), h('div', { class: 'dk-keys' },
        key('', { 'aria-label': 'Stop (twice: back to the first track)', onclick: stop }, icon('stop')), key('', { 'aria-label': 'Previous track', onclick: () => player.prev() }, icon('prev')),
        key('', { 'aria-label': 'Search back (hold)', ...hold(-1) }, icon('rew')), key('', { 'aria-label': 'Search forward (hold)', ...hold(1) }, icon('ff')),
        key('', { 'aria-label': 'Next track', onclick: () => player.next() }, icon('next')), E.play)),
      h('div', {}, h('div', { class: 'dk-zl' }, 'Display and play mode'), h('div', { class: 'dk-modes' }, E.tm, E.disc, E.rep, E.rnd)));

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

    const look = h('select', { 'aria-label': 'Display color', onchange: e => set({ deckLed: e.target.value }) }, ...Object.entries(LEDS).map(([k, l]) => h('option', { value: k }, l)));
    E.look = look;
    root.replaceChildren(h('div', { class: 'dk-face' }, disp, h('div', { class: 'dk-ctl' }, left, pad, jogW, speedW)),
      h('div', { class: 'dk-foot' }, h('label', { class: 'muted small' }, 'Display ', look),
        h('span', { class: 'muted small' }, 'The deck changes playback only: speed, key lock and where you are. Rips and recordings never pass through it.')));
    paintControls();
  }

  // ---- actions
  function playPause() { if (!player.item) { say('NOTHING LOADED  PLAY SOMETHING FROM THE LIBRARY'); return; } player.toggle(); }
  async function stop() {
    if (!player.item) return;
    if (player.playing || player.pos() > 0.05) { player.pause(); player.seek(0); say('STOP'); return; }
    if (player.index > 0) { await player.cue(0); say('STOP  TRACK 01'); }      // pressed again: back to the first track, stopped
  }
  function endSearch() { if (search) { search = 0; say(''); } }
  function cycleRepeat() { const next = { off: 'one', one: 'all', all: 'off' }[player.repeat] || 'off'; player.setRepeat(next); say({ off: 'REPEAT OFF', one: 'REPEAT 1', all: 'REPEAT ALL' }[next]); }
  async function enter() {
    if (!entry) { playPause(); return; }
    const tg = entryTarget(entry, { index: player.index, count: player.queue.length, durOf: i => +(player.queue[i]?.duration) || (i === player.index ? player.dur() : 0) }); entry = null;
    if (tg.error) { say(tg.error.toUpperCase()); return; }
    const [m, s, f] = timecode(tg.at); say(`GO TO ${String(tg.index + 1).padStart(2, '0')}  ${m}:${s}:${f}`);
    if (tg.index === player.index) { player.seek(tg.at); player.play(); } else if (await player.cue(tg.index, tg.at)) player.play();
  }
  function setPct(pct) {
    if (!player.speedOk()) { say(player.dj ? 'DJ MODE SETS EACH DECK\'S TEMPO' : 'A STEM SET PLAYS AT NORMAL SPEED'); paintControls(); return; }
    const v = clampSpeed(pct, range()); player.setSpeed(1 + v / 100); say('SPEED ' + speedText(v, range()), 1500);
  }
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
  function step(sec) { if (!player.item) return; player.seek(Math.max(0, Math.min((player.dur() || Infinity) - 0.01, player.pos() + sec))); jogRot(sec > 0 ? 4 : -4); }
  function jogRot(d) { jog = jog || { rot: 0 }; jog.rot = (jog.rot || 0) + d; spin(jog.rot); }
  const spin = deg => { E.wheel.style.transform = `rotate(${deg.toFixed(1)}deg)`; };

  // ---- painting
  function paintControls() {
    if (!built) return; const r = range(), lim = rangeLimits(r), ok = player.speedOk();
    Object.assign(E.slider, { min: lim.min, max: lim.max, step: lim.step, disabled: !ok }); E.slider.value = pctOf(player.speed);
    E.smax.textContent = r >= 50 ? '150%' : '+' + r; E.smin.textContent = r >= 50 ? '50%' : '−' + r;
    E.ranges.forEach((b, i) => { b.classList.toggle('on', RANGES[i] === r); b.setAttribute('aria-pressed', String(RANGES[i] === r)); });
    const on = (b, v) => { b.classList.toggle('on', !!v); b.setAttribute('aria-pressed', String(!!v)); };
    on(E.lockKey, player.keyLock); on(E.dial, S('deckJog') !== 'shuttle'); on(E.shut, S('deckJog') === 'shuttle'); on(E.slow, !S('deckJogFast')); on(E.fast, !!S('deckJogFast'));
    on(E.rep, player.repeat !== 'off'); E.rep.lastChild.textContent = { off: 'Repeat', one: 'Repeat 1', all: 'Repeat all' }[player.repeat] || 'Repeat';
    on(E.rnd, player.shuffle); on(E.disc, S('deckDisc')); E.tm.lastChild.textContent = { elapsed: 'Elapsed', remain: 'Remain', total: 'Total remain' }[mode()]; E.tm.classList.toggle('on', mode() !== 'elapsed');
    E.play.lastChild.textContent = player.playing ? 'Pause' : 'Play'; E.play.firstChild.replaceChildren(icon(player.playing ? 'pause' : 'play'));
    root.dataset.led = LEDS[S('deckLed')] ? S('deckLed') : 'amber'; E.look.value = root.dataset.led;
    const g = grid(player.index, player.queue.length); g.forEach((c, i) => { const el = E.cal[i]; el.textContent = String(c.n).padStart(2, '0'); el.className = 'dk-cell' + (c.has ? '' : ' off') + (c.current ? ' cur' : c.played ? ' played' : ''); });
    qt = queueTimes(player.queue, player.index);
    E.rangeTxt.textContent = r >= 50 ? '50–150%' : '±' + r + '%'; E.why.textContent = player.dj ? 'DJ MODE' : !ok ? 'STEMS AT 1×' : '';
    paintChip();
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
    const m = mode(), st = shownTime({ pos, dur, mode: m, disc: !!S('deckDisc'), ...qt }), warn = eom({ pos, dur, playing }), lit = !warn || blink;
    let tr = it ? String(player.index + 1).padStart(2, '0') : '--', t = it ? timecode(st.secs) : ['--', '--', '--'], sign = st.minus && it ? '-' : ' ';
    const fOn = k => !entry || FIELDS[entry.f] !== k || blink;
    if (entry) { tr = entry.v[0].padStart(2, ' '); t = [1, 2, 3].map(k => entry.v[k].padStart(2, ' ')); sign = ' '; }
    E.tr[0].el.style.display = tr.length > 2 ? '' : 'none'; const tr3 = tr.padStart(3, ' ');
    E.tr.forEach((d, i) => setDigit(d, tr3[i], fOn('track')));
    setDigit(E.ix[0], it ? '0' : '-'); setDigit(E.ix[1], it ? '1' : '-');
    setDigit(E.time[0], sign, lit); [['min', 0], ['sec', 1], ['frame', 2]].forEach(([k, i]) => { setDigit(E.time[1 + i * 2], t[i][0], lit && fOn(k)); setDigit(E.time[2 + i * 2], t[i][1], lit && fOn(k)); });
    const L = (el, on) => el.classList.toggle('on', !!on);
    L(E.top.ELAPSED, m === 'elapsed'); L(E.top.REMAIN, m === 'remain'); L(E.top['TOTAL REMAIN'], m === 'total'); L(E.top.DISC, S('deckDisc')); L(E.top.EOM, warn && blink);
    L(E.st.PLAY, playing); L(E.st.PAUSE, it && !playing); L(E.st.SEARCH, search || Math.abs(shuttle) > 20); L(E.st.RANDOM, player.shuffle); L(E.st['REP 1'], player.repeat === 'one'); L(E.st['REP ALL'], player.repeat === 'all');
    L(E.lock, player.keyLock);
    const [dm, ds] = timecode(qt.before + pos), [tm, ts] = timecode(qt.total); E.discLine.textContent = it ? `QUEUE ${dm}:${ds} / ${tm}:${ts}` : 'NO DISC';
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

  // ---- showing it: drawn every frame only while it is on screen
  let raf = 0;
  const loop = now => { raf = 0; if (!root.hidden && isShown()) { frame(now); raf = requestAnimationFrame(loop); } };
  function show() {
    const on = S('nowPanel') === 'cd'; root.hidden = !on; if (on && !built) build(); if (on) paintControls(); if (on && !raf && isShown()) raf = requestAnimationFrame(loop);
  }
  player.addEventListener('change', () => { if (built) paintControls(); else paintChip(); });
  if (chip) chip.onclick = () => { player.setSpeed(1); };
  paintSwitch(); show(); paintChip();
  return { show, settingsChanged: () => { if (built) paintControls(); }, _entry: () => entry };
}
