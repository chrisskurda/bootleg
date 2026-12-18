// Headphone profiles (AutoEq, api.headphones): a correction for the headphones in use runs before these filters, picked by hand or by
// the name of the output, and remembered per output. Equalizer: ten peaking filters (low and high shelves at the ends) inserted between the player and the speakers, and a
// page in the left pane to set them. An example of an extension that adds a view (api.ui.addView) and processes audio
// (api.audio.insert). Settings are kept per extension, so the curve survives restarts.
export const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Loudness: [5, 4, 1, 0, -1, 0, 0, 1, 3, 4],
  Night: [-4, -3, -1, 0, 0, 1, 1, 0, -2, -4],
};
const label = hz => (hz >= 1000 ? hz / 1000 + 'k' : String(hz));

export function activate(api) {
  const ctx = api.audio.context, gains = api.settings.get('gains', PRESETS.Flat.slice()); let on = api.settings.get('on', true), preamp = api.settings.get('preamp', 0);
  const pre = ctx.createGain(), filters = BANDS.map((f, i) => { const b = ctx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === BANDS.length - 1 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = 1.1; return b; });
  filters.reduce((a, b) => (a.connect(b), b), pre);
  const apply = () => { pre.gain.value = on ? 10 ** (preamp / 20) : 1; filters.forEach((b, i) => { b.gain.value = on ? gains[i] : 0; }); paintCurve(); };
  const save = () => { api.settings.set('gains', gains); api.settings.set('on', on); api.settings.set('preamp', preamp); };
  // the headphone correction: IIR filters from the profile's biquads, ahead of the preamp and the bands in the same stage
  const HP = api.headphones || { coeffs: () => null, peakDb: () => 0, output: async () => null, catalog: async () => null, detect: () => ({}), search: () => [], kinds: {}, mine: { get: () => ({ ids: [], variants: {} }) } }, hpIn = ctx.createGain(); let hp = api.settings.get('hp', null), hpAuto = api.settings.get('hpAuto', true), hpBind = api.settings.get('hpBind', {}), iir = [], lastOut = null, fromOutput = false, hpNote = '';
  const hpDb = () => (on && hp && hpIn.gain.value > 0 ? 20 * Math.log10(hpIn.gain.value) : 0);
  function applyHp() {
    hpIn.disconnect(); iir.forEach(n => { try { n.disconnect(); } catch { /* gone */ } }); iir = [];
    const cs = on && hp ? hp.f.map(f => HP.coeffs(f, ctx.sampleRate)).filter(Boolean) : [];
    iir = cs.map(c => ctx.createIIRFilter(c.b, c.a));
    // the profile's own preamp is a ceiling; the measured peak of what this player's filters do may ask for more
    hpIn.gain.value = cs.length ? Math.min(10 ** (Math.min(hp.pre, 0) / 20), 10 ** (-HP.peakDb(hp.f, ctx.sampleRate) / 20)) : 1;
    [hpIn, ...iir, pre].reduce((a, b) => (a.connect(b), b)); paintCurve(); paintHp();
  }
  const saveHp = () => { api.settings.set('hp', hp); api.settings.set('hpAuto', hpAuto); api.settings.set('hpBind', hpBind); };
  async function setHp(model, { remember = true, toast = false } = {}) {
    if (model) { const m = HP.mine.get(), v = model.variants[m.variants[model.id] | 0] || model.variants[0]; hp = { id: model.id, name: model.name, src: v.src, pre: v.pre, f: v.f }; on = true; } else hp = null;
    fromOutput = !remember; if (remember && lastOut) hpBind[lastOut] = model ? model.id : '';
    saveHp(); save(); applyHp(); apply(); if (toast && model) api.toast(`Headphones: ${model.name}`);
  }
  // which headphones are on: the output's name (the desktop app tells it), the remembered pick for it, else a match by name
  async function detectNow() {
    const out = await HP.output(); if (!out || out === lastOut) return; lastOut = out;
    const cat = await HP.catalog(); if (!cat) return;
    if (out in hpBind) { hpNote = `${out}: remembered`; return setHp(cat.models.find(m => m.id === hpBind[out]) || null, { remember: false }); }
    const r = hpAuto ? HP.detect(out, cat.models) : { auto: null };
    hpNote = r.auto ? `${out}: matched` : `${out}: no profile matches its name`;
    if (r.auto) return setHp(r.auto, { remember: false, toast: true });
    if (fromOutput && hp) return setHp(null, { remember: false });
    paintHp();
  }
  const timer = setInterval(() => detectNow().catch(() => {}), 15000); detectNow().catch(() => {});
  const remove = api.audio.insert(hpIn, filters[filters.length - 1]);      // one stage: the headphone filters, then the preamp and the bands

  let curve = null, sliders = [], vals = [];
  function paintCurve() {
    if (!curve) return; const w = curve.width = curve.clientWidth * devicePixelRatio || 600, hgt = curve.height = 120 * devicePixelRatio, g = curve.getContext('2d'), n = 200;
    const fr = new Float32Array(n).map((_, i) => 20 * Math.pow(1000, i / (n - 1))), mag = new Float32Array(n).fill(1), m = new Float32Array(n), ph = new Float32Array(n);
    for (const b of [...iir, ...filters]) { b.getFrequencyResponse(fr, m, ph); for (let i = 0; i < n; i++) mag[i] *= m[i]; }
    const themed = (name, fallback) => getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;      // drawn in the theme's colors (as of this paint)
    g.clearRect(0, 0, w, hgt); g.strokeStyle = themed('--line', '#272d42'); g.beginPath(); g.moveTo(0, hgt / 2); g.lineTo(w, hgt / 2); g.stroke();
    g.strokeStyle = on ? themed('--accent2', '#ff5fd2') : themed('--faint', '#5d6585'); g.lineWidth = 2 * devicePixelRatio; g.beginPath();
    for (let i = 0; i < n; i++) { const db = 20 * Math.log10(mag[i]) + preamp + hpDb(), y = hgt / 2 - db / 15 * (hgt / 2); i ? g.lineTo(i / (n - 1) * w, y) : g.moveTo(0, y); } g.stroke();
  }
  const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'style') e.style.cssText = v; else e.setAttribute(k, v); } e.append(...kids); return e; };
  const fmtDb = v => (v > 0 ? '+' : '') + v + ' dB';
  // the headphones row: what is applied, choose by search (my headphones first), and the automatic switch
  let hpBox = null;
  function paintHp() {
    if (!hpBox) return; const t = (tag, a, ...k) => el(tag, a, ...k);
    const cur = t('span', {}, t('b', {}, hp ? hp.name : 'No headphone correction'), hp ? t('span', { class: 'muted small' }, `  ${hp.src} · ${hp.f.length} filters · preamp ${hp.pre} dB`) : '');
    const auto = t('label', { class: 'muted small', title: 'Use the profile whose name matches the output (the desktop app reads the output’s name); your pick is remembered for that output' }, t('input', { type: 'checkbox', checked: hpAuto, onchange: e => { hpAuto = e.target.checked; lastOut = null; saveHp(); detectNow().catch(() => {}); } }), ' pick by output name');
    const list = t('div', { class: 'small' }), q = t('input', { type: 'search', placeholder: 'Search headphones…', 'aria-label': 'Search headphones', oninput: () => fill() });
    const fill = async () => {
      const cat = await HP.catalog(); if (!cat) { list.textContent = 'The headphone list isn’t in this build.'; return; }
      const mine = new Set(HP.mine.get().ids), found = q.value.trim() ? HP.search(cat.models, q.value) : cat.models.filter(m => mine.has(m.id));
      list.replaceChildren(...found.slice(0, 12).map(m => t('div', {}, t('button', { class: 'link', onclick: () => { setHp(m); open = false; paintHp(); } }, m.name), t('span', { class: 'muted small' }, `  ${HP.kinds[m.kind] || m.kind} · ${m.variants[0].src}`))), found.length > 12 ? t('div', { class: 'muted small' }, `${found.length - 12} more: type more`) : '', !found.length ? t('div', { class: 'muted small' }, q.value.trim() ? 'Nothing found.' : 'Search the list, or choose “My headphones” on the Devices page.') : '');
    };
    hpBox.replaceChildren(t('div', { class: 'toolbar', style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' }, t('span', { class: 'muted' }, 'Headphones'), cur,
      t('button', { class: 'btn', onclick: () => { open = !open; paintHp(); if (open) fill(); } }, open ? 'Close' : 'Choose…'), hp ? t('button', { class: 'btn', onclick: () => { setHp(null); } }, 'None') : '', auto),
      hpNote ? t('div', { class: 'muted small' }, hpNote) : '', open ? t('div', {}, q, list) : '');
  }
  let open = false;
  const removeView = api.ui.addView({ title: 'Equalizer', mount(root) {
    const onBox = el('input', { type: 'checkbox', onchange: e => { on = e.target.checked; apply(); save(); } }); onBox.checked = on;
    const presetSel = el('select', { onchange: e => { const p = PRESETS[e.target.value]; if (!p) return; p.forEach((v, i) => { gains[i] = v; sliders[i].value = v; vals[i].textContent = fmtDb(v); }); apply(); save(); } }, el('option', { value: '' }, 'Preset…'), ...Object.keys(PRESETS).map(k => el('option', { value: k }, k)));
    const preIn = el('input', { type: 'range', min: -12, max: 6, step: 0.5, value: preamp, oninput: e => { preamp = +e.target.value; preOut.textContent = fmtDb(preamp); apply(); }, onchange: save }), preOut = el('span', { class: 'mono small' }, fmtDb(preamp));
    vals = BANDS.map((_, i) => el('span', { class: 'mono small' }, fmtDb(gains[i])));
    sliders = BANDS.map((f, i) => { const s = el('input', { type: 'range', min: -12, max: 12, step: 0.5, value: gains[i], 'aria-label': label(f) + ' Hz', oninput: e => { gains[i] = +e.target.value; vals[i].textContent = fmtDb(gains[i]); presetSel.value = ''; apply(); }, onchange: save }); return s; });
    curve = el('canvas', { style: 'width:100%;height:120px;display:block;background:var(--well);border-radius:8px;margin:12px 0' });
    root.append(el('div', { style: 'max-width:760px;padding-top:14px' },
      el('div', { class: 'toolbar', style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' }, el('h3', { style: 'margin:0' }, 'Equalizer'), el('label', { class: 'muted' }, onBox, ' on'), presetSel, el('label', { class: 'muted', style: 'display:flex;gap:6px;align-items:center' }, 'Preamp ', preIn, preOut)),
      (hpBox = el('div', { style: 'margin-top:10px' }), paintHp(), hpBox),
      curve,
      el('div', { style: 'display:grid;grid-template-columns:repeat(10,1fr);gap:6px;text-align:center' }, ...sliders.map((s, i) => el('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:4px' },
        el('div', { style: 'height:170px;display:grid;place-items:center' }, Object.assign(s, { style: 'writing-mode:vertical-lr;direction:rtl;height:160px;width:24px' })), vals[i], el('b', { class: 'small' }, label(BANDS[i]))))),
      el('p', { class: 'muted small' }, 'The equalizer shapes what you hear. The visualizer and meters still see the music as it is.')));
    requestAnimationFrame(paintCurve); const ro = new ResizeObserver(paintCurve); ro.observe(curve); return () => ro.disconnect();
  } });
  applyHp(); apply();
  return { stop() { clearInterval(timer); removeView(); remove(); try { hpIn.disconnect(); iir.forEach(n => n.disconnect()); } catch { /* gone */ } try { pre.disconnect(); filters.forEach(f => f.disconnect()); } catch { /* gone */ } }, status: () => (on ? `on — ${gains.some(Boolean) || preamp ? 'custom curve' : 'flat'}${hp ? `, ${hp.name}` : ''}` : 'bypassed') };
}
