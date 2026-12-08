// The Devices page: pair SD cards and USB-storage players, choose what goes on each, sync, and bring back what was
// played and rated on them. Desktop only. Logic: devices.js; the card itself: src-tauri/src/devices.rs.
import { filesFor, selectionFor, hasSelection, mergeOutbox, notesFor, human, MODES, canReceiveServers, serversFor } from '/lib/devices.js';
import { ALL, forDevice, addTo, ensure, rename as renamePlaylist, findMusic } from '/lib/device-playlists.js';
import { QUALITIES } from '/lib/offline.js';
import { searchPlaylists, summaryOf } from '/lib/playlist-search.js';
import { ownerName, placement, placementText, placeKey, catchUpText } from '/lib/owners.js';

const RATINGS = { 0: 'Off', 3: '★★★ and up', 3.5: '★★★½ and up', 4: '★★★★ and up', 4.5: '★★★★½ and up', 5: '★★★★★ only' };
const ago = s => { if (!s) return 'never'; const d = Date.now() / 1000 - s; return d < 90 ? 'just now' : d < 5400 ? Math.round(d / 60) + ' min ago' : d < 129600 ? Math.round(d / 3600) + ' h ago' : new Date(s * 1000).toLocaleDateString(); };

import { initPlayers } from './players-ui.js';
import { loadProfiles, storageTypes, syncPatch } from './device-profiles.js';
import { initHeadphones } from './headphones-ui.js';
import { buildPlayers, buildOutputs, makeOutput, outputFromProfile, outputFromProfiles, profilesToOffer, profilesOf, preferredOf, mergeRecords, dropProfileFrom, idsToSend, syncedTo, capturedBy, fromDevice } from './devices-model.js';
import { detect as detectHp } from './headphones.js';
import { presetFromModel } from './eq.js';
import { initDeviceTabs } from './devices-tabs.js';

// formats a device can be set to play (device format 1's default list), and what a simple player gets when paired
const CODECS = ['mp3', 'flac', 'm4a', 'ogg', 'opus', 'wav'];
// what tracks a player can't play are converted to ("" = skipped)
const CONVERT = { 'mp3-v0': 'MP3 V0 (best, variable)', 'mp3-v2': 'MP3 V2 (smaller)', 'mp3-320': 'MP3 320', 'mp3-192': 'MP3 192', 'mp3-128': 'MP3 128', '': 'don’t convert: skip them' };
// an album's cover image beside its tracks, as players look for it (the library keeps each folder's images)
const COVER_NAME = /^(cover|folder|front|album|albumart(small)?)\.(jpe?g|png)$/i;

export function initDevices({ root, root2 = null, h, lib, notes, history, stats = null, keyOf, toast, store, plural, offline = null, remotes = null, servers = null, casts = null, eqc = null, nav = null, capture = null }) {
  const players = initPlayers({ h, toast, remotes, media: () => media });      // paired devices and devices on the network (players-ui.js)
  const T = window.__TAURI__, invoke = T?.core?.invoke;
  const headphones = initHeadphones({ h, store, toast, invoke });      // headphone profiles to send to devices (headphones-ui.js)
  headphones.onChange(() => paint());
  const known = () => store.get('devices.known', {});
  let knownList = null;                                          // known() as a list, for the many → device buttons (cleared when it changes)          // paired media this computer has seen, by id
  const remember = m => { const k = known(); k[m.id] = { id: m.id, name: m.name, volume: m.volume, lastSeen: Date.now(), player: ownerName(m, names) || k[m.id]?.player || '', carrier: m.carrier?.name || '' }; store.set('devices.known', k); knownList = null; };
  // who storage belongs to (owners.js): paired devices' names by id; "Not now" for this session; storage a device
  // carries for its owner, answered once per storage and device
  let names = {};
  const notNow = new Set();
  const carrying = () => store.get('devices.carrying', {});
  // storage the person chose not to see (Devices → Hide), by its id when paired, else the volume's own id or its place;
  // and whether mounted disk images are shown (Devices → Advanced)
  const hideKey = m => m.paired ? `id:${m.id}` : m.uuid ? `uuid:${m.uuid}` : `vol:${m.volume}`;
  const hiddenMap = () => store.get('devices.hidden', {});
  const hide = m => { const x = hiddenMap(); x[hideKey(m)] = { name: m.paired ? m.name : m.label, at: Date.now() }; store.set('devices.hidden', x); toast(`${m.paired ? m.name : m.label} is hidden: Devices → Advanced shows it again`); paint(); };
  const unhide = k => { const x = hiddenMap(); delete x[k]; store.set('devices.hidden', x); paint(); };
  let advancedOpen = false;
  const forget = id => { const k = known(); delete k[id]; store.set('devices.known', k); knownList = null; };
  const state = new Map();                                       // volume → { plan, busy, progress, confirm, msg }
  const st = v => { if (!state.has(v)) state.set(v, {}); return state.get(v); };
  let media = [], loading = false, timer = 0, systemName = '';      // systemName: the output the computer plays through now

  async function refresh() {
    if (!invoke || loading) return; loading = true;
    // cards and drives on this computer, plus the storage of paired devices on the network (Wi-Fi sync: link_sync.rs)
    systemName = (await invoke('audio_output').catch(() => null)) || '';
    try { const [local, wifi] = await Promise.all([invoke('devices_list', { known: Object.values(known()).map(k => k.volume).filter(v => !v.startsWith('link:')) }), invoke('link_media').catch(() => [])]); media = [...local, ...wifi];
      names = Object.fromEntries((await invoke('link_peers').catch(() => [])).map(p => [p.id, p.name]));
      media.filter(m => m.paired && m.id).forEach(remember); }
    catch (e) { toast('Devices: ' + (e.message || e), true); }
    // what connected devices kept for themselves (as guests on someone else's storage): brought in quietly
    const carriers = new Set(media.filter(m => m.rev11 && m.carrier).map(m => m.carrier.id));
    for (const id of carriers) await bringBackPlayer(id, true).catch(e => toast(`Devices: ${e.message || e}`, true));
    // every other connected device may hold plays from its own folders; one too old to be asked is passed over
    for (const d of await invoke('link_devices').catch(() => [])) if (d.online && !carriers.has(d.id)) await bringBackPlayer(d.id, true).catch(e => console.warn('device outbox', d.name, e));
    loading = false; paint();
    for (const m of media.filter(m => m.paired && m.id)) await playlistDefaults(m).catch(e => toast(`${m.name}: ${e.message || e}`, true));
  }
  // the first time bootleg sees a device, its own playlist and "All devices" go into its selection (device-playlists.js);
  // after that the selection is the user's, so removing one sticks
  async function playlistDefaults(m) {
    const done = store.get('devices.playlistDefaults', {});
    if (done[m.id] || st(m.volume).busy) return;
    const names = [await ensure(notes, forDevice(m)), await ensure(notes, ALL)], have = m.playlists || [];
    const add = names.filter(n => !have.includes(n));
    if (add.length) await set(m, { playlists: [...add, ...have] });
    done[m.id] = Date.now(); store.set('devices.playlistDefaults', done);
  }
  // put tracks on a device playlist (and that playlist into the device's selection when the device is here)
  async function sendTo(target, tracks) {
    const { added, playlist } = await addTo(notes, target, tracks.map(keyOf));
    const here = target.id === ALL.id ? media.filter(m => m.paired && m.id) : media.filter(m => m.paired && target.id === forDevice(m).id);
    for (const m of here) if (!(m.playlists || []).includes(playlist.name)) await set(m, { playlists: [playlist.name, ...(m.playlists || [])] });
    toast(added ? `${plural(added, 'track')} added to “${playlist.name}”: they go on with the next sync` : `Already on “${playlist.name}”`);
    paint();
  }
  // "→ device" for library rows and albums: All devices, or one paired device
  function sendButton(getTracks, cls = 'mini') {
    if (!invoke) return '';
    const devs = knownList ||= Object.values(known());
    if (!devs.length) return '';
    const b = h('button', { class: cls, title: 'Put on a device: adds to a device playlist, synced with the device', onclick: e => {
      e.stopPropagation();
      const close = () => pick.replaceWith(b);
      const go = t => async ev => { ev.stopPropagation(); close(); try { await sendTo(t, getTracks()); } catch (err) { toast(String(err.message || err), true); } };
      const pick = h('span', { class: 'dv-send' }, h('span', { class: 'muted small' }, 'to '),
        h('button', { class: 'mini', onclick: go(ALL) }, 'All devices'), ...devs.map(d => h('button', { class: 'mini', onclick: go(forDevice(d)) }, d.name)),
        h('button', { class: 'mini', title: 'Cancel', onclick: ev => { ev.stopPropagation(); close(); } }, '✕'));
      b.replaceWith(pick);
    } }, '→ device');
    return b;
  }

  // ---- selection → files
  // server tracks: their copy in the offline store at the card's quality (or one fetched for this sync)
  const quality = m => m.select?.quality || offline?.config.quality || 'original';
  async function selection(m) {
    const all = [...lib.tracks, ...lib.renders], byKey = new Map(all.map(t => [keyOf(t), t]));
    const doc = await notes.export(), playlists = await notes.playlists(), fetched = st(m.volume).fetched;
    const sel = selectionFor(m, { playlists, byKey, records: doc.tracks, stats: stats ? await stats.refresh() : new Map() });
    const localOf = src => fetched?.get(src.path) || offline?.keptPath(src, quality(m)) || null;
    const coverOf = t => { const p = t.src?.path; if (!p || t.src.kind === 'remote') return null; const im = lib.side?.get(p.slice(0, p.lastIndexOf('/')))?.images?.find(e => COVER_NAME.test(e.src.name)); return im?.src.path || null; };
    // a server track's album cover, once per album: a source the offline store fetches like the track (offline.js jobFor)
    const coverSrcOf = t => { const r = t.src?.remote, id = r?.item?.coverId; return t.src?.kind === 'remote' && id ? { kind: 'remote', cover: true, name: 'cover.jpg', path: `${t.src.path.slice(0, t.src.path.lastIndexOf('/'))}/cover:${id}`, remote: r } : null; };
    const { files, skipped: sk, remote } = filesFor(sel.tracks, { keyOf, stems: m.stems, localOf, coverOf, coverSrcOf });
    const skipped = offline ? sk : [...sk, ...remote.map(r => ({ track: r.track, title: r.title, why: 'on a server (the desktop app fetches server tracks)' }))];
    return { files, remote: offline ? remote : [], skipped: [...sel.missing, ...skipped], keys: sel.tracks.map(keyOf), playlists: sel.playlists.map(p => ({ name: p.name, tracks: p.items.map(keyOf) })), byKey };
  }

  async function bringBack(m, quiet = false) {
    const files = await invoke('device_outbox', { volume: m.volume });
    if (!files.length) { if (!quiet) toast('Nothing new from the player'); return null; }
    const all = new Set([...lib.tracks, ...lib.renders].map(keyOf));
    const r = await mergeOutbox(notes, files, { history, known: k => all.has(k) });
    await invoke('device_outbox_ack', { volume: m.volume, files: files.map(f => f.file) });
    const bits = [r.ratings && plural(r.ratings, 'rating'), r.notes && plural(r.notes, 'note'), r.tags && plural(r.tags, 'tag change'), r.playlists && plural(r.playlists, 'playlist'), r.plays && plural(r.plays, 'play'), r.skips && plural(r.skips, 'skip')].filter(Boolean);
    if (!quiet || bits.length) toast(`From ${m.name}: ${bits.join(', ') || 'nothing that applies here'}${r.unknown ? ` (${r.unknown} for files bootleg didn’t put there, kept in the play history)` : ''}`);
    return r;
  }

  /// A device's own outbox (link protocol 1.1): plays and ratings it made as a guest on someone else's storage
  async function bringBackPlayer(id, quiet = false) {
    const files = await invoke('device_player_outbox', { id });
    if (!files.length) return null;
    const all = new Set([...lib.tracks, ...lib.renders].map(keyOf));
    const r = await mergeOutbox(notes, files, { history, known: k => all.has(k) });
    await invoke('device_player_outbox_ack', { id, files: files.map(f => f.file) });
    const bits = [r.ratings && plural(r.ratings, 'rating'), r.notes && plural(r.notes, 'note'), r.tags && plural(r.tags, 'tag change'), r.playlists && plural(r.playlists, 'playlist'), r.plays && plural(r.plays, 'play'), r.skips && plural(r.skips, 'skip')].filter(Boolean);
    if (!quiet || bits.length) toast(`From ${names[id] || id}: ${bits.join(', ') || 'nothing that applies here'}`);
    return r;
  }

  /// The answer to "where does this storage belong" (owners.js placement): bring in what was made with it first if
  /// asked, then change the owner (the device carrying it asks the person holding it too), or just remember the answer
  async function place(m, q, c, { catchUp, name }) {
    const s = st(m.volume);
    try {
      if (catchUp) {
        s.busy = 'Bringing in plays and ratings…'; paint();
        await bringBack(m, true);
        for (const p of (q.owner?.player ? [{ id: q.owner.player }] : q.previous)) if (media.some(x => x.carrier?.id === p.id && x.rev11)) await bringBackPlayer(p.id, true);
      }
      if (c.send) {
        const send = c.askName ? { ...c.send, name: (name || '').trim() } : c.send;
        if (!send.name) { s.busy = null; toast('Type the name of the player it belongs to', true); paint(); return; }
        s.busy = `Waiting for a yes on ${q.carrier.name}…`; paint();
        const n = await invoke('device_owner', { volume: m.volume, player: send.player, name: send.name, drop: send.drop });
        Object.assign(m, n); remember(m);
        toast(c.kind === 'move' ? `${m.name} is ${q.carrier.name}'s now` : `${q.carrier.name} is carrying ${m.name} for ${send.name}`);
      } else {
        const k = carrying(); k[m.id] = q.carrier.id; store.set('devices.carrying', k);
        toast(`${q.carrier.name} is carrying ${m.name} for ${q.owner?.name || 'its owner'}`);
      }
    } catch (e) { toast(String(e.message || e), true); }
    s.busy = null; refresh();
  }
  function placeBox(m) {
    const q = placement(m, { names, notNow, carrying: carrying() });
    if (!q) return '';
    const s = st(m.volume);
    const connected = id => media.some(x => x.carrier?.id === id && x.rev11);
    const catchUp = h('input', { type: 'checkbox', checked: true });
    const named = h('input', { placeholder: 'e.g. Living room hifi', 'aria-label': 'Name of the player it belongs to', style: 'width:180px' });
    return h('div', { class: 'dv-place' },
      h('div', {}, h('b', {}, placementText(m, q))),
      h('div', { class: 'small muted' }, 'Move it if it lives there now: its music, playlists and settings stay. If that device only carries it (to sync it over Wi-Fi for a player that has none, or for a while), it plays from it but keeps its own plays and ratings to itself. Changing who it belongs to is confirmed on the device.'),
      h('label', { class: 'small' }, catchUp, ' ', catchUpText(q, connected)),
      h('div', { class: 'cbtns' },
        ...q.choices.map(c => c.askName
          ? h('span', {}, named, ' ', h('button', { class: 'btn', disabled: !!s.busy, onclick: () => place(m, q, c, { catchUp: catchUp.checked, name: named.value }) }, c.label.replace('a player without bootleg…', 'this player')))
          : h('button', { class: 'btn' + (c.kind === 'move' ? ' primary' : ''), disabled: !!s.busy, onclick: () => place(m, q, c, { catchUp: catchUp.checked }) }, c.label)),
        h('button', { class: 'link', onclick: () => { notNow.add(placeKey(m)); paint(); } }, 'Not now')));
  }

  async function check(m) {
    const s = st(m.volume); s.confirm = false; s.msg = '';
    if (!hasSelection(m)) { s.plan = null; s.msg = 'Nothing is chosen for this device yet: tick one or more playlists below, or pick “Also rated” / “Also loved”.'; paint(); return null; }
    s.busy = 'Checking…'; paint();
    try {
      const sel = await selection(m);
      s.plan = await invoke('device_plan', { volume: m.volume, items: sel.files, playlists: sel.playlists });
      s.remote = sel.remote; s.pending = offline && sel.remote.length ? offline.pendingFor(sel.remote.map(r => r.src), quality(m)) : null;
      s.plan.skipped = [...sel.skipped, ...s.plan.skipped.map(x => ({ ...x, title: sel.byKey.get(x.track)?.title || (x.track.startsWith('playlist:') ? `Playlist “${x.track.slice(9)}”` : x.track) }))];
      s.keys = sel.keys;
    } catch (e) { s.plan = null; s.msg = String(e.message || e); }
    s.busy = null; paint();
    return s.plan;
  }

  async function sync(m) {
    const s = st(m.volume);
    if (!s.plan) { await check(m); if (!s.plan) return; if (s.plan.delete && !s.confirm) { s.confirm = true; paint(); return; } }
    if (s.remote?.length) {                                         // server tracks first: into the offline store (or just for this copy)
      s.busy = 'Downloading server tracks…'; s.progress = { done: 0, total: s.remote.length, what: '' }; paint();
      try {
        const r = await offline.localFor(s.remote.map(x => x.src), { quality: quality(m), card: m.name, onProgress: p => { s.progress = { done: p.done, total: p.total, what: `download ${p.what}` }; paintProgress(m.volume); } });
        s.fetched = r.map; s.fetchFailed = r.failed;
      } catch (e) { toast(String(e.message || e), true); s.busy = null; s.progress = null; paint(); return; }
      s.busy = null; s.progress = null; s.plan = null;
      await check(m); if (!s.plan) return;
      if (s.fetchFailed?.length) s.plan.skipped.push(...s.fetchFailed.map(f => ({ track: f.key, title: f.key.split('/').pop(), why: `couldn’t download: ${f.why}` })));
      if (s.plan.delete && !s.confirm) { s.remote = []; s.pending = null; s.confirm = true; paint(); return; }      // downloads are done: the yes applies this plan (retrying failed ones here asked forever)
    }
    if (s.plan.short_by) { toast(`Doesn’t fit: ${human(s.plan.short_by)} short. Choose less, or use Fill.`, true); return; }
    s.busy = 'Syncing…'; s.progress = { done: 0, total: 1, what: '' }; paint();
    try {
      await bringBack(m, true);                                   // the player's ratings first, so notes.json carries them
      const ch = new T.core.Channel(); ch.onmessage = p => { s.progress = p; paintProgress(m.volume); };
      const r = await invoke('device_apply', { planId: s.plan.id, onProgress: ch });
      await invoke('device_write_notes', { volume: m.volume, doc: await notesFor(notes, s.keys || []) }).catch(() => {});
      await sendServers(m).catch(e => toast(`${m.name}: servers not sent: ${e.message || e}`, true));
      await headphones.send(m, true).catch(e => toast(`${m.name}: headphone profiles not sent: ${e.message || e}`, true));
      toast(r.cancelled ? `Stopped. ${plural(r.copied, 'file')} copied so far.` : `${m.name}: ${plural(r.copied, 'file')} copied (${human(r.bytes)}), ${r.deleted} removed${r.failed.length ? `, ${r.failed.length} failed` : ''}`, !!r.failed.length);
      s.msg = [r.rewritten ? `${plural(r.rewritten, 'file')} read back wrong from ${m.name} and had to be written again. Every file was checked, so what's there is right — but a device that does this may be failing: test it (f3 on a Mac or Linux, H2testw on Windows).` : '', ...r.failed.slice(0, 5).map(([p, e]) => `${p}: ${e}`)].filter(Boolean).join('\n');
    } catch (e) { toast(String(e.message || e), true); }
    s.plan = null; s.busy = null; s.progress = null; s.confirm = false; s.fetched = null; s.remote = null; s.pending = null;
    await offline?.afterCard(); await refresh();
  }

  // ---- server connections (device format §5a, §5b): only for storage a player with a network and a key has used
  const canReceive = canReceiveServers;
  // at each sync: the chosen connections, their secrets read from the keychain for this send only and sealed on the way
  async function sendServers(m) {
    if (!servers || !invoke || (!canReceive(m) && !(m.sources || []).length)) return null;
    const { sources, secrets } = await serversFor(m, servers.list(), servers.secret);
    return invoke('device_sources', { volume: m.volume, sources, secrets });
  }
  function serversRow(m) {
    const all = servers?.list() || [];
    if (!all.length) return '';
    if (!canReceive(m)) return row('Servers', 'Server connections go to devices whose player can reach a network and says so (bootleg-pod 0.6 and later). No player here has yet: open bootleg-pod on it once.', h('span', { class: 'muted small' }, 'not offered'));
    const on = m.servers || [];
    const there = new Set(m.sources || []);
    return h('div', { class: 'srow' }, h('span', {}, h('b', {}, 'Servers'), h('small', {}, 'Connections sent with each sync, so the device can use them without being set up. Sign-ins are sealed to the device: only it can open them (a lost card leaks nothing, unless the device keeps its key on that same card).')),
      h('span', { class: 'dv-pls' }, ...all.map(c => h('button', { class: 'mini' + (on.includes(c.id) ? ' on' : ''), title: `${c.kind}${there.has(c.id) ? ' · on the device now' : ''}: click to ${on.includes(c.id) ? 'stop sending it' : 'send it'}`,
        onclick: () => set(m, { servers: on.includes(c.id) ? on.filter(x => x !== c.id) : [...on, c.id] }) }, c.title || c.kind))));
  }

  async function set(m, patch) {
    try { const n = await invoke('device_settings', { volume: m.volume, patch }); Object.assign(m, n); st(m.volume).plan = null; remember(m); }
    catch (e) { toast(String(e.message || e), true); }
    paint();
  }

  // ---- painting
  const bar = m => {
    if (!m.total) return '';
    const used = m.total - (m.free ?? 0), ours = m.bytes || 0;
    return h('div', { class: 'dv-space', title: `${human(m.free)} free of ${human(m.total)}` },
      h('i', { class: 'other', style: `width:${Math.max(0, (used - ours) / m.total * 100)}%` }), h('i', { class: 'ours', style: `width:${ours / m.total * 100}%` }));
  };
  const row = (label, hint, input) => h('label', { class: 'srow' }, h('span', {}, h('b', {}, label), hint ? h('small', {}, hint) : ''), input);

  // types: device profiles for players that don't run bootleg (speaker, car stereo …: vendor/bootleg-devices), chosen here
  function pairForm(m, types) {
    const name = h('input', { value: m.label, 'aria-label': 'Name' }), mode = h('select', { 'aria-label': 'Mode' }, ...Object.entries(MODES).map(([k, x]) => h('option', { value: k }, x.label)));
    const folder = h('input', { value: 'Music/bootleg', 'aria-label': 'Folder on the device', title: 'bootleg’s music goes in this folder on the device' });
    const wifi = m.volume.startsWith('link:');
    // what plays it: a phone or handheld (bootleg-pod reads everything), or a type with its own settings
    const what = h('select', { 'aria-label': 'What plays it', onchange: () => { const t = types.find(p => p.id === what.value); folder.value = t?.sync?.root ?? 'Music/bootleg'; mode.value = t?.sync?.mode || 'add'; } },
      h('option', { value: '' }, 'A phone, handheld or bootleg-pod'), ...(wifi ? [] : types.map(p => h('option', { value: p.id }, p.name))));
    // storage on a device over Wi-Fi (link:…): the device asks the person holding it, and nothing is written without a yes there
    const hint = h('span', { class: 'muted small' });
    return h('div', { class: 'lib-head' }, name, wifi ? '' : what, mode, folder,
      h('button', { class: 'btn primary', onclick: async ev => {
        const b = ev.currentTarget; b.disabled = true;
        if (wifi) { b.textContent = 'Waiting for the device…'; hint.textContent = ' Confirm on the device: press A or tap Set up (within a minute).'; }
        try {
          const t = types.find(p => p.id === what.value);
          let n = await invoke('device_pair', { volume: m.volume, name: name.value || m.label, mode: mode.value, root: folder.value, kind: t ? t.id : null });
          // the type's settings, keeping what was typed in the form
          if (t) n = await invoke('device_settings', { volume: n.volume, patch: { ...syncPatch(t), mode: mode.value, root: folder.value } });
          remember(n); toast(`Paired ${n.name}${t ? ` as ${t.name}` : ''}`); refresh();
        }
        catch (e) { toast(String(e.message || e), true); b.disabled = false; b.textContent = 'Pair'; hint.textContent = ''; }
      } }, 'Pair'), hint);
  }

  function planBox(m) {
    const s = st(m.volume), p = s.plan;
    if (s.busy && !s.progress) return h('div', { class: 'muted small' }, s.busy);
    if (s.progress) return h('div', { class: 'dv-prog', 'data-vol': m.volume }, h('div', { class: 'pbar' }, h('i', { style: `width:${s.progress.done / Math.max(1, s.progress.total) * 100}%` })), h('span', { class: 'small muted' }, s.progress.what), h('button', { class: 'link', onclick: () => invoke('device_cancel') }, 'stop'));
    const out = [];
    if (s.msg) out.push(h('pre', { class: 'err' }, s.msg));
    if (!p) return out.length ? h('div', {}, ...out) : '';
    const parts = [`${plural(p.copy, 'file')} to copy (${human(p.bytes_in)})`, p.delete ? `${p.delete} of bootleg’s files to remove (${human(p.bytes_freed)} freed)` : '', p.playlists ? plural(p.playlists, 'playlist') : '', `${p.unchanged} already there`, p.kept_unselected ? `${p.kept_unselected} no longer chosen but kept (Add mode never deletes)` : ''].filter(Boolean);
    if (s.pending?.n) out.push(h('div', { class: 'small' }, `First, ${plural(s.pending.n, 'server file')} to download${s.pending.bytes ? ` (about ${human(s.pending.bytes)})` : ''}, ${offline?.config.cardFetch === 'temp' ? 'just for this copy' : 'kept offline on this computer too'} (Settings → Offline). The numbers below are for what’s here already.`));
    out.push(h('div', { class: p.short_by ? 'err' : 'small' }, p.short_by ? `Doesn’t fit: ${human(p.short_by)} short. Mirror copies all or nothing; choose less, free space, or use Fill.` : parts.join(' · ')));
    if (s.confirm) out.push(h('div', { class: 'dv-confirm' }, h('span', {}, `This removes ${plural(p.delete, 'file')} bootleg put on the device. Files you put there yourself are never touched.`), h('button', { class: 'btn primary', onclick: () => sync(m) }, 'Remove and sync'), h('button', { class: 'btn', onclick: () => { s.confirm = false; s.plan = null; paint(); } }, 'Cancel')));
    if (p.renamed.length) out.push(h('div', { class: 'small muted' }, `${plural(p.renamed.length, 'track')} got a “(bootleg)” name because a file of yours already has that name.`));
    if (p.skipped.length) out.push(h('details', { class: 'small', open: !p.copy && !p.unchanged }, h('summary', {}, `${p.skipped.length} left out`), h('ul', {}, ...p.skipped.slice(0, 300).map(x => h('li', {}, h('b', {}, x.title || x.track), ' — ', x.why)))));
    if (p.preview.length) out.push(h('details', { class: 'small' }, h('summary', {}, 'What changes on the device'), h('pre', { class: 'dv-preview' }, p.preview.join('\n') + (p.copy + p.delete + p.playlists > p.preview.length ? '\n…' : ''))));
    return h('div', { class: 'dv-plan' }, ...out);
  }

  // the card's playlists, in priority order, and a search (by name, or by a track, artist or album in it) to add more
  function plPicker(m, playlists) {
    const s = st(m.volume); let byKey = null;
    const resolve = p => { byKey ||= new Map([...lib.tracks, ...lib.renders].map(t => [keyOf(t), t])); return p.items.map(k => byKey.get(k)).filter(Boolean); };
    const move = (i, by) => { const l = m.playlists.slice(), j = i + by; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; set(m, { playlists: l }); };
    const chosen = m.playlists.length ? h('div', { class: 'off-rules' }, ...m.playlists.map((name, i) => {
      const p = playlists.find(x => x.name === name);
      return h('div', { class: 'off-rule' }, h('span', {}, h('b', {}, name), ' ', h('span', { class: 'muted small' }, p ? `${p.items.length.toLocaleString()} tracks${p.server ? ' · ☁ server' : ''}` : 'not found (renamed or deleted?)')), h('span', { class: 'grow' }),
        h('button', { class: 'mini', title: 'Earlier (first when space runs out)', onclick: () => move(i, -1) }, '↑'), h('button', { class: 'mini', title: 'Later', onclick: () => move(i, 1) }, '↓'),
        h('button', { class: 'mini', onclick: () => set(m, { playlists: m.playlists.filter(x => x !== name) }) }, 'remove'));
    })) : h('span', { class: 'muted small' }, 'None chosen yet.');
    const results = h('div', { class: 'dv-plres' });
    const show = () => {
      const q = (s.plq || '').trim();
      if (!q) { results.replaceChildren(h('span', { class: 'muted small' }, `${playlists.length.toLocaleString()} playlists. Type to find one by its name, or by a track, artist or album in it; or an artist, album or track to put on “${forDevice(m).name}”.`)); return; }
      const found = searchPlaylists(playlists.filter(p => !m.playlists.includes(p.name)), q, resolve), top = found.slice(0, 15);
      // artists, albums and tracks go onto this device's own playlist
      const mus = findMusic([...lib.tracks, ...lib.renders], q, 5), mine = forDevice(m);
      const addMusic = (label, sub, tracks) => h('div', { class: 'dv-plhit' }, h('button', { class: 'mini', onclick: () => { s.plq = ''; sendTo(mine, tracks).catch(e => toast(String(e.message || e), true)); } }, '+ add'),
        h('span', {}, h('b', {}, label), ' ', h('span', { class: 'muted small' }, sub)));
      const music = [...mus.artists.map(a => addMusic(a.name, `artist · ${plural(a.tracks.length, 'track')}`, a.tracks)),
        ...mus.albums.map(a => addMusic(a.name, `album${a.artist ? ' by ' + a.artist : ''} · ${plural(a.tracks.length, 'track')}`, a.tracks)),
        ...mus.tracks.map(t => addMusic(t.title, `track${t.artist ? ' by ' + t.artist : ''}`, [t]))];
      results.replaceChildren(
        music.length ? h('div', { class: 'muted small' }, `Artists, albums and tracks (onto “${mine.name}”)`) : '', ...music,
        top.length ? h('div', { class: 'muted small' }, 'Playlists') : '',...top.map(({ p, tracks, hits, nameHit }) => h('div', { class: 'dv-plhit' },
        h('button', { class: 'mini', onclick: () => { s.plq = ''; set(m, { playlists: [...m.playlists, p.name] }); } }, '+ add'),
        h('span', {}, h('b', {}, p.name), p.server ? h('span', { class: 'chip' }, '☁ server') : '', ' ', h('span', { class: 'muted small' }, `${p.items.length.toLocaleString()} tracks · ${summaryOf(tracks).artists || 'none in the library'}`),
          !nameHit && hits.length ? h('div', { class: 'small' }, `${hits.length} matching: ${hits.slice(0, 3).map(t => t.title + (t.artist ? ' — ' + t.artist : '')).join(' · ')}${hits.length > 3 ? ' …' : ''}`) : ''))),
        found.length > top.length ? h('span', { class: 'muted small' }, `…and ${found.length - top.length} more: type more to narrow it down.`) : '', found.length || music.length ? '' : h('span', { class: 'muted small' }, 'Nothing matches.'));
    };
    const input = h('input', { type: 'search', placeholder: 'Find a playlist, artist, album or track…', value: s.plq || '', 'aria-label': 'Find a playlist, artist, album or track to add', oninput: e => { s.plq = e.target.value; show(); } });
    show();
    return h('div', { class: 'dv-pick' }, chosen, input, results);
  }

  function pairedCard(m, playlists, types) {
    const s = st(m.volume), sel = m.select || {};
    const player = m.players?.length ? m.players.map(p => `${names[p.id] || (p.name !== 'bootleg-pod' && p.name) || p.id}${p.app ? ` (${p.app})` : ''}${m.owner?.player === p.id ? ', owner' : ''}, ${ago(p.last_seen)}`).join('; ') : 'No player has reported in. bootleg-pod does; other players work without it.';
    // Wi-Fi storage in a 1.1 device is set up like a card: type, formats, converting (the computer converts when sending)
    const wifiOld = m.volume.startsWith('link:') && !m.rev11;
    const where = m.owner ? `Belongs to ${ownerName(m, names)}${m.carrier && m.owner.player !== m.carrier.id ? `, carried by ${m.carrier.name}` : ''}` : '';
    const plBoxes = playlists.length ? plPicker(m, playlists) : h('span', { class: 'muted small' }, 'No playlists yet (Playlists → save the queue).');
    const selectNumber = (field, choices) => h('select', { onchange: e => set(m, { select: { ...sel, [field]: +e.target.value } }) },
      ...choices.map(([value, label]) => h('option', { value, selected: (+sel[field] || 0) === value }, label)));
    return h('div', { class: 'lib-card dv-card' + (m.error ? ' bad' : '') },
      h('div', { class: 'lib-head' }, h('input', { value: m.name, 'aria-label': 'Name', onchange: async e => { const old = { ...m }; await set(m, { name: e.target.value }); const r = await renamePlaylist(notes, old, m.name).catch(() => null); if (r) set(m, { playlists: (m.playlists || []).map(n => n === r.from ? r.to : n) }); } }), h('span', { class: 'chip' }, types.find(p => p.id === m.kind)?.name || (m.kind === 'generic' ? 'player' : m.kind)), h('span', { class: 'muted small' }, m.volume), h('span', { class: 'grow' }), h('span', { class: 'small muted' }, `${human(m.free)} free · bootleg: ${plural(m.files, 'file')} (${human(m.bytes)}) · synced ${ago(m.last_sync)}`)),
      bar(m),
      placeBox(m),
      where ? h('div', { class: 'small' }, where) : '',
      m.error ? h('div', { class: 'err' }, m.error) : '',
      m.recovered ? h('div', { class: 'small muted' }, m.recovered) : '',
      h('div', { class: 'small muted' }, 'Player: ', player),
      row('Mode', MODES[m.mode]?.hint, h('select', { onchange: e => set(m, { mode: e.target.value }) }, ...Object.entries(MODES).map(([k, x]) => h('option', { value: k, selected: k === m.mode }, x.label)))),
      h('div', { class: 'srow col' }, h('span', {}, h('b', {}, 'Playlists'), h('small', {}, `Copied in this order, first ones first when space runs out. Each is also written to the device as an .m3u8. “${forDevice(m).name}” and “${ALL.name}” are this device’s own: add artists, albums or tracks to them here or with → device in the library.`)), plBoxes),
      row('Also rated', 'Every track with at least this rating.', h('select', { onchange: e => set(m, { select: { ...sel, min_rating: +e.target.value } }) }, ...Object.entries(RATINGS).map(([k, l]) => h('option', { value: k, selected: +k === (+sel.min_rating || 0) }, l)))),
      row('Also loved', 'Tracks with a heart (a server’s favourites too).', h('input', { type: 'checkbox', checked: !!sel.starred, onchange: e => set(m, { select: { ...sel, starred: e.target.checked } }) })),
      row('Also recently added', 'Tracks that appeared in the library lately.', selectNumber('recent_days', [[0, 'Off'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']])),
      row('Also most played', 'By the play history and imported counts.', selectNumber('most_played', [[0, 'Off'], [50, 'Top 50'], [100, 'Top 100'], [500, 'Top 500']])),
      offline ? row('Server tracks', 'Quality of server tracks on this device. High and Space saver are converted by the server (MP3), so they fit more and play on any player.', h('select', { onchange: e => set(m, { select: { ...sel, quality: e.target.value || undefined } }) }, h('option', { value: '', selected: !sel.quality }, `Same as Offline (${QUALITIES[offline.config.quality]?.split(/[:(]/)[0].trim() || 'Original'})`), ...Object.entries(QUALITIES).map(([k, l]) => h('option', { value: k, selected: sel.quality === k }, l)))) : '',
      wifiOld ? '' : row('Type', 'What plays this device. Choosing a type applies its settings (formats, converting, mode, folder, names); you can change each afterwards.',
        h('select', { onchange: async e => { const t = types.find(p => p.id === e.target.value); if (!t) return; await set(m, syncPatch(t)); toast(`${m.name}: ${t.name} settings applied`); } },
          ...(types.some(p => p.id === m.kind) ? [] : [h('option', { value: '', selected: true }, m.kind === 'generic' ? 'A phone, handheld or player (as set below)' : m.kind)]),
          ...types.map(p => h('option', { value: p.id, selected: p.id === m.kind }, p.name)))),
      h('div', { class: 'srow' }, h('span', {}, h('b', {}, 'Plays'), h('small', {}, wifiOld ? 'The formats this player can play. Over Wi-Fi to this device, tracks in other formats are skipped (update its bootleg-pod to have them converted).' : 'The formats this player can play. Tracks in other formats are converted (or skipped, if you choose so).')),
        h('span', { class: 'dv-pls' }, ...CODECS.map(c => h('button', { class: 'mini' + ((m.codecs || []).includes(c) ? ' on' : ''), title: (m.codecs || []).includes(c) ? 'Plays it: click to stop sending it' : 'Doesn’t play it: click to send it', onclick: () => set(m, { codecs: (m.codecs || []).includes(c) ? m.codecs.filter(x => x !== c) : [...(m.codecs || []), c] }) }, c.toUpperCase())),
          h('label', { class: 'small', title: 'Names without accents or other characters simple players can’t show' }, h('input', { type: 'checkbox', checked: !!m.ascii, onchange: e => set(m, { ascii: e.target.checked }) }), ' plain names'),
          wifiOld ? '' : h('select', { 'aria-label': 'Convert others to', title: 'What tracks in other formats become', onchange: e => set(m, { transcode_to: e.target.value }) }, ...Object.entries(CONVERT).map(([k, l]) => h('option', { value: k, selected: k === (m.transcode_to ?? 'mp3-v0') }, k ? `others → ${l}` : l))))),
      serversRow(m),
      headphones.deviceRow(m, row, paint),
      row('Stems', 'Stem sets go as their mix and details by default (a few MB). With this on, their stems go too.', h('input', { type: 'checkbox', checked: m.stems, onchange: e => set(m, { stems: e.target.checked }) })),
      row('Keep free', 'Space to leave free on the device (e.g. 2GB). Fill and Add stop there.', h('input', { value: m.keep_free, placeholder: '0', style: 'width:90px', onchange: e => set(m, { keep_free: e.target.value }) })),
      m.outbox ? h('div', { class: 'dv-out' }, h('span', {}, `${m.outbox.toLocaleString()} ${m.outbox === 1 ? 'play, rating or note' : 'plays, ratings and notes'} from the player waiting.`), h('button', { class: 'btn', onclick: async () => { await bringBack(m).catch(e => toast(String(e), true)); refresh(); } }, 'Bring them in')) : '',
      h('div', { class: 'cbtns' },
        h('button', { class: 'btn', disabled: !!s.busy, onclick: () => check(m) }, 'Check'),
        h('button', { class: 'btn primary', disabled: !!s.busy || !!m.error, onclick: () => sync(m) }, 'Sync'),
        h('span', { class: 'grow' }),
        s.unpair ? h('span', { class: 'dv-confirm' }, 'Unpair? The music stays on the device as ordinary files.', h('button', { class: 'btn', onclick: async () => { try { await invoke('device_unpair', { volume: m.volume }); forget(m.id); toast(`Unpaired ${m.name}`); } catch (e) { toast(String(e), true); } s.unpair = false; refresh(); } }, 'Unpair'), h('button', { class: 'link', onclick: () => { s.unpair = false; paint(); } }, 'cancel'))
          : h('span', {}, h('button', { class: 'link', title: 'Don’t show this device here (Devices → Advanced shows it again)', onclick: () => hide(m) }, 'Hide'), ' · ', h('button', { class: 'link', onclick: () => { s.unpair = true; paint(); } }, 'Unpair…'))),
      planBox(m));
  }

  // storage that isn't paired: what it is and the form to pair it
  const looseCard = (m, types) => h('div', { class: 'lib-card' }, h('div', { class: 'lib-head' }, h('b', {}, m.label), m.volume_kind === 'image' ? h('span', { class: 'chip' }, 'disk image') : '', h('span', { class: 'muted small' }, m.volume), h('span', { class: 'grow' }), h('span', { class: 'small muted' }, `${human(m.free)} free of ${human(m.total)}${m.fat32 ? ' · FAT32' : ''}`), h('button', { class: 'link small', title: 'Don’t show this storage or offer to sync it (Devices → Advanced shows it again)', onclick: () => hide(m) }, 'Hide')),
                m.error ? h('div', { class: 'err' }, m.error) : h('div', { class: 'muted small' }, m.volume.startsWith('link:') ? 'Over Wi-Fi or a cable: the device asks before anything is written. Pairing writes only a .bootleg folder on it.' : 'Pairing writes only a .bootleg folder on it.'), m.error ? '' : pairForm(m, types));

  function paintProgress(volume) {
    const el = (active() || root).querySelector(`.dv-prog[data-vol="${CSS.escape(volume)}"]`), p = st(volume).progress; if (!el || !p) return paint();
    el.querySelector('i').style.width = (p.done / Math.max(1, p.total) * 100) + '%'; el.querySelector('span').textContent = p.what;
  }

  // Devices → Advanced: disk images, and storage the person hid
  function advanced(hidden, showImages, images) {
    const keys = Object.keys(hidden);
    return h('div', { class: 'dv-advanced' },
      h('button', { class: 'link small', onclick: () => { advancedOpen = !advancedOpen; paint(); } }, `${advancedOpen ? '▾' : '▸'} Advanced${keys.length ? ` · ${keys.length} hidden` : ''}${images && !showImages ? ` · ${images} disk image${images === 1 ? '' : 's'} not shown` : ''}`),
      advancedOpen ? h('div', { class: 'srow col' },
        h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: showImages, onchange: e => { store.set('devices.showImages', e.target.checked); paint(); } }),
          ' Show mounted disk images (for preparing a card image or testing a sync; a disk image is not a device)'),
        keys.length ? h('div', { class: 'small' }, h('b', {}, 'Hidden storage'), ...keys.map(k => h('div', { class: 'srow' }, h('span', {}, hidden[k].name || k), h('button', { class: 'link small', onclick: () => unhide(k) }, 'Show again'))))
          : h('div', { class: 'muted small' }, 'Nothing hidden. Hide storage you never want to sync (a backup drive, a camera card) with Hide on its card.')) : '');
  }

  // two pages draw the same data: the long one (root) and the tabbed one (root2, devices-tabs.js), until the tabbed one has everything
  const active = () => !root.hidden ? root : root2 && !root2.hidden ? root2 : null;
  const tabs = root2 ? initDeviceTabs({ h, store, root: root2 }) : null;
  if (root2) { root2.addEventListener('devices-tab', () => paint()); players.onChange(() => { if (active() === root2) paint(); }); }
  const addFolder = async () => { const d = await T.dialog.open({ directory: true, title: 'The device’s folder' }); if (!d) return; media.push({ volume: d, label: d.split(/[\\/]/).pop(), paired: false }); paint(); };
  // headphones and speakers the person named (devices-model.js): kept in the app's store; a card is never touched by removing one
  const savedOutputs = () => store.get('devices.outputs', []);
  // a headphone device's EQ is its correction as an ordinary EQ preset: made once (an unedited one is reused), and followed while the
  // device's EQ is left on "headphone correction" (`eqAuto`); an EQ the person picked for the device is never replaced
  const hpPreset = o => { const p = preferredOf(o), m = p && headphones.model(p.id); if (!m || !eqc) return null; const want = presetFromModel(m, p.variant | 0);
    const have = eqc.eq.all().find(x => !x.builtin && x.hp?.id === want.hp.id && x.hp.src === want.hp.src && !x.preamp && !x.gains.some(g => g)); return (have || eqc.eq.create(want)).id; };
  const withEq = o => { if (!o.hp || o.eqAuto === false || (o.eq && !o.eqAuto)) return o; const id = hpPreset(o); return id ? { ...o, eq: id, eqAuto: true } : o; };
  const addOutput = f => { const all = savedOutputs(), o = withEq(makeOutput(f, all.map(x => x.id))); store.set('devices.outputs', [...all, o]); paint(); return o; };
  const updateOutput = (id, patch) => { store.set('devices.outputs', savedOutputs().map(o => o.id === id ? withEq({ ...o, ...patch }) : o)); eqc?.refresh().catch(() => {}); paint(); };
  // a headphone profile made a device: the output carries the model's specs; the model joins "My headphones" so it syncs too
  const addProfileOutput = (id, variant = 0) => { const m = headphones.model(id); if (!m || savedOutputs().some(o => profilesOf(o).some(p => p.id === id))) return null; headphones.choose(id, variant); return addOutput(outputFromProfile(m, variant)); };
  // several profiles of the same headphones as one device; and devices that are the same headphones merged into one
  const addProfilesOutput = ids => { const ms = ids.map(headphones.model).filter(Boolean); if (!ms.length) return null; for (const m of ms) headphones.choose(m.id, headphones.mine().variants[m.id] | 0); return addOutput(outputFromProfiles(ms, m => headphones.mine().variants[m.id] | 0, savedOutputs().map(x => x.id))); };
  const mergeOutputs = ids => { const all = savedOutputs(), outs = ids.map(id => all.find(o => o.id === id)).filter(Boolean); if (outs.length < 2) return null; const m = withEq(mergeRecords(outs)); store.set('devices.outputs', all.filter(o => o.id === m.id || !ids.includes(o.id)).map(o => o.id === m.id ? m : o)); paint(); return m; };
  const dropProfileOf = (id, hpId) => { store.set('devices.outputs', savedOutputs().map(o => o.id === id ? withEq(dropProfileFrom(o, hpId)) : o)); eqc?.refresh().catch(() => {}); paint(); };
  let lastModel = null;      // the players as last drawn: which player a storage belongs to, for the profile each one is sent
  headphones.setResolver((m, mine) => { const pl = lastModel?.players.find(p => p.storage.some(x => x.volume === m.volume)), r = idsToSend(savedOutputs(), mine.ids, pl?.key || ''); return { ids: r.ids, variants: { ...mine.variants, ...r.variants } }; });
  const removeOutput = id => { store.set('devices.outputs', savedOutputs().filter(o => o.id !== id)); paint(); };
  casts?.onChange(() => { if (active() === root2) paint(); });
  eqc?.onChange(() => { if (active() === root2) paint(); });
  const dropProfile = id => { eqc.eq.remove(id); store.set('devices.outputs', savedOutputs().map(o => o.eq === id ? (({ eq, ...rest }) => rest)(o) : o)); eqc.refresh(); paint(); };
  async function paintTabs() {
    if (!invoke) { root2.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'Devices'), h('br'), 'Syncing to players needs the bootleg desktop app.')); return; }
    const playlists = await notes.playlists(), types = storageTypes(await loadProfiles()), hidden = hiddenMap(), showImages = store.get('devices.showImages', false);
    const pd = players.data();
    const model = buildPlayers({ paired: pd.paired, found: pd.found, media, known: known(), hidden: m => !!hidden[hideKey(m)], showImages });
    const images = media.filter(m => !m.paired && m.volume_kind === 'image').length;
    const fits = (o, system) => profilesOf(o).some(p => { const m = headphones.model(p.id); return !!m && detectHp(system, [m]).auto === m; });
    lastModel = model;
    const outputs = buildOutputs({ saved: savedOutputs(), system: systemName, cast: casts?.list() || [], active: casts?.active() || null, fits });
    const records = (await notes.export()).tracks, made = capturedBy(records), sources = capture ? await capture.sources().catch(() => []) : [];
    const profilesLeft = profilesToOffer(headphones.mine().ids, savedOutputs()).map(id => headphones.model(id)).filter(Boolean);
    const synced = o => { const seen = new Map(); for (const p of profilesOf(o)) for (const x of syncedTo(p.id, model.players, headphones.mine().ids, headphones.modeOf)) if (!seen.has(x.key)) seen.set(x.key, x); return [...seen.values()]; };
    model.players.forEach(p => { p.outputs = outputs.outputs.filter(o => o.playerKey === p.key); });
    tabs.paint(model, { eqc, dropProfile, mineHp: () => headphones.mine().ids, mineVariant: id => headphones.mine().variants[id], outputs, addProfileOutput, addProfilesOutput, mergeOutputs, dropProfileOf, chooseHp: headphones.choose, profilesLeft, synced, hpModel: headphones.model, nav, capture, sources, made, madeBy: name => fromDevice(records, name), keyOf, lib, addOutput, updateOutput, removeOutput, hpPanel: headphones.panel, repaint: paint, rescan: () => { casts?.scan(); refresh(); }, players, loading, refresh, addFolder, human, ago, pairedCard: m => pairedCard(m, playlists, types), looseCard: m => looseCard(m, types),
      forgetKnown: id => { forget(id); paint(); }, advanced: () => advanced(hidden, showImages, images) });
  }
  async function paint() {
    if (active() === root2) return paintTabs();
    if (root.hidden) return;
    if (!invoke) { root.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'Devices'), h('br'), 'Syncing to players needs the bootleg desktop app.')); return; }
    const playlists = await notes.playlists(), types = storageTypes(await loadProfiles());
    const hidden = hiddenMap(), showImages = store.get('devices.showImages', false), shown = m => !hidden[hideKey(m)];
    const paired = media.filter(m => m.paired && shown(m)), others = media.filter(m => !m.paired && shown(m) && (m.volume_kind !== 'image' || showImages));
    const images = media.filter(m => !m.paired && m.volume_kind === 'image').length;
    const away = Object.values(known()).filter(k => !paired.some(m => m.id === k.id));
    root.replaceChildren(h('div', { class: 'settings devices' },
      h('div', { class: 'lib-head' }, h('h3', { class: 'grow' }, 'Devices'), h('button', { class: 'btn', onclick: refresh }, loading ? 'Looking…' : 'Refresh'),
        h('button', { class: 'btn', title: 'Pair a folder that isn’t listed (a player mounted somewhere else)', onclick: async () => { const d = await T.dialog.open({ directory: true, title: 'The device’s folder' }); if (!d) return; media.push({ volume: d, label: d.split(/[\\/]/).pop(), paired: false }); paint(); } }, 'Use a folder…')),
      h('div', { class: 'muted small' }, 'bootleg only ever replaces or removes files it put on a device itself (it keeps a list in a hidden .bootleg folder there). Your own files are never touched.'),
      players.el,
      headphones.panel,
      ...paired.map(m => pairedCard(m, playlists, types)),
      others.length ? h('h3', {}, 'Not paired') : '',
      ...others.map(m => looseCard(m, types)),
      away.length ? h('h3', {}, 'Paired, not connected') : '',
      ...away.map(k => h('div', { class: 'srow' }, h('span', {}, h('b', {}, k.name), h('small', {}, `Last seen ${new Date(k.lastSeen).toLocaleString()}${k.player ? ` in ${k.player}` : ''} at ${k.volume}`)), h('button', { class: 'link', onclick: () => { forget(k.id); paint(); } }, 'forget'))),
      advanced(hidden, showImages, images),
      !media.length && !away.length ? h('div', { class: 'empty' }, h('b', {}, 'No devices found.'), h('br'), 'Connect a player or its storage (an SD card or a USB drive), then press Refresh. A device running bootleg-pod on this network syncs over Wi-Fi once paired (above). (Phones over MTP come later.)') : ''));
  }

  return {
    shown() { paint(); refresh(); players.shown(); clearInterval(timer); timer = setInterval(() => { if (!active()) clearInterval(timer); else if (![...state.values()].some(s => s.busy)) refresh(); }, 15000); },
    refresh, sendButton,
  };
}
