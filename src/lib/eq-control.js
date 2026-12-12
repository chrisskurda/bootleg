// Which EQ profile plays now, and the one-time move from the Equalizer extension. The Devices page edits profiles and points
// outputs at them (eq.js); this keeps the audio chain (eq-engine.js) matching: it follows the output in use (the system's name
// for it, checked every 15 s and on change) and a profile being edited is heard live.
//
// The Equalizer extension and this are two engines for the same job, so this applies nothing while the extension is on, and while
// its own switch is off (it is on unless turned off before): it never doubles the EQ. The systemwide EQ is the default preset; an output with an
// EQ of its own (a headphone's correction, say) uses that instead while it is the one in use.
import { eqStore, fromExtension, profileFor } from './eq.js';
import { makeOutput, profilesOf } from './devices-model.js';
import { detect } from './headphones.js';

const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** The settings of the Equalizer extension, as the extension API keeps them (`ext.equalizer.<key>`) */
export const extensionSettings = store => ({ gains: store.get('ext.equalizer.gains', undefined), preamp: store.get('ext.equalizer.preamp', 0), on: store.get('ext.equalizer.on', true), hp: store.get('ext.equalizer.hp', null), hpBind: store.get('ext.equalizer.hpBind', {}) });

/**
 * Moves the extension's curve and remembered headphones into profiles, once: profiles are created, the default is set, and each
 * remembered output name becomes an output (if it isn't one) that points at its profile.
 * @returns {{profiles: number, outputs: number}} what was made
 */
export function migrate(store, models = [], { setDefault = true } = {}) {
  const eq = eqStore(store); if (eq.migrated()) return { profiles: 0, outputs: 0 };
  const ext = extensionSettings(store);
  // remembered headphones can't be turned into profiles without the catalog: wait for it rather than drop them for good
  if (!models.length && Object.values(ext.hpBind || {}).some(Boolean)) return { profiles: 0, outputs: 0, waiting: true };
  const m = fromExtension(ext, models), outputs = store.get('devices.outputs', []);
  m.profiles.forEach(p => eq.save(p));
  // the old curve becomes what plays everywhere only when asked for (EQ switched on) or the extension is still on: a curve left behind by a disabled extension is kept as a profile, not applied
  if (m.defaultId && setDefault && !eq.defaultId()) eq.setDefault(m.defaultId);
  let made = 0;
  for (const b of m.binds) {
    const at = outputs.findIndex(o => o.via !== 'cast' && same(o.match, b.name));
    if (at >= 0) { if (!outputs[at].eq) outputs[at] = { ...outputs[at], eq: b.profile }; }
    else { outputs.push({ ...makeOutput({ name: b.name, kind: 'headphones', via: 'system', match: b.name }, outputs.map(o => o.id)), eq: b.profile }); made++; }
  }
  store.set('devices.outputs', outputs); store.set('eq.migrated', true);
  return { profiles: m.profiles.length, outputs: made };
}

export function initEqControl({ store, engine, outputName, extensionOn = () => false, loadModels = async () => [] }) {
  const eq = eqStore(store); let name = '', models = [], activeId = null, draft = null, listeners = [], timer = 0, sig = '';
  const emit = () => { const now = [eq.on(), extensionOn(), name, activeId].join('|'); if (now === sig) return; sig = now; listeners.forEach(f => f()); };
  const fits = (o, n) => profilesOf(o).some(p => { const m = models.find(x => x.id === p.id); return !!m && detect(n, [m]).auto === m; });
  async function refresh() {
    if (!eq.on() || extensionOn()) { engine.set(null); activeId = null; emit(); return; }
    name = (await outputName().catch(() => null)) || '';
    activeId = profileFor(name, store.get('devices.outputs', []), eq.defaultId(), fits);
    const p = activeId ? eq.get(activeId) : null;
    engine.set(draft && draft.id === activeId ? draft : p); emit();
  }
  return {
    eq, refresh,
    /** what is playing: the output's name, and the profile it uses (an id or null) */
    get now() { return { output: name, profile: activeId, applying: eq.on() && !extensionOn() }; },
    get extensionOn() { return extensionOn(); },
    setOn: async v => { eq.setOn(v); if (v) { await loadModels().then(ms => migrate(store, ms)).catch(() => {}); } await refresh(); },
    /** a profile being edited is heard at once when it is the one playing; null when editing ends */
    preview: p => { draft = p; if (activeId && p && p.id === activeId) engine.set(p); else if (!p) refresh(); },
    start() { clearInterval(timer); timer = setInterval(() => refresh().catch(() => {}), 15000); loadModels().catch(() => []).then(ms => { models = ms; migrate(store, ms, { setDefault: extensionOn() }); }).then(() => refresh()).catch(() => {}); },
    onChange: f => { listeners.push(f); },
  };
}
