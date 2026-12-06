// Fills the play history from this computer: what the player plays, and when each track first appeared in the library.
import { ListenTracker, outcome } from './listening.js';
import { historyEntry } from './play-history.js';
import { offlineUrl } from './offline-hook.js';

const PLAY_TICK_MS = 250;
const ADDED_DELAY_MS = 2000;      // a scan reports many changes: one pass after they settle

/** How a track was played: its own `file`, a `copy` of a server's, or a `stream` from the server (device format §6). */
export const viaOf = (item, copyOf = offlineUrl) => (item.src?.kind !== 'remote' ? 'file' : copyOf(item.src.path) ? 'copy' : 'stream');

/** What the history keeps about the track besides its key, so an entry still reads when the file is gone. */
const described = item => ({ title: item.title || '', artist: item.artist || '', album: item.album || '' });

export class PlayRecorder {
  constructor({ player, history, keyOf, now = () => Date.now(), onError = () => {} }) {
    Object.assign(this, { player, history, keyOf, now, onError, tracker: new ListenTracker({ now }), _chain: Promise.resolve() });
    this._listens = new WeakMap();      // listen → { key, entry } (the entry once it is stored)
  }
  tick() {
    const player = this.player, item = player.video ? null : player.item;      // a music video's clock is not the track's
    const events = this.tracker.tick(item, item ? player.pos() : 0, !!item && player.playing, item ? player.dur() || item.duration : 0);
    if (events.ended) this._end(events.ended);
    if (events.started) this._listens.set(events.started, { key: this.keyOf(events.started.item), via: viaOf(events.started.item) });
    // a play is stored as soon as it counts, so closing the app afterwards doesn't lose it
    if (events.counted) this._store(events.counted, 'play', false);
  }
  /** Ends what is being listened to (the window is closing). */
  close() { const ended = this.tracker.close(); if (ended) this._end(ended); return this._chain; }
  _end({ listen, complete }) {
    const type = this._listens.get(listen)?.entry ? 'play' : outcome(listen.heard, listen.duration, complete);
    if (type) this._store(listen, type, complete);
  }
  _store(listen, type, complete) {
    const kept = this._listens.get(listen); if (!kept) return;
    const first = !kept.entry, ts = kept.entry?.ts ?? this.now();
    kept.entry = historyEntry({
      ...described(listen.item), key: kept.key, via: kept.via, type, ts, startedAt: listen.startedAt,
      seconds: Math.round(listen.heard), duration: Math.round(listen.duration), complete,
    });
    const entry = kept.entry;
    this._chain = this._chain.then(async () => {
      const player = await this.history.deviceId(), mine = { ...entry, player };
      await (first ? this.history.record([mine]) : this.history.amend(mine));
    }).catch(this.onError);
  }
}

/** The library root an item came from: a library folder, or a server connection. '' when there is none. */
export function rootOf(item, roots) {
  const source = item.src, path = source?.path || item.dir || '';
  if (source?.kind === 'remote') return path.split('/')[0];
  return roots.find(root => path.startsWith(root.replace(/\/?$/, '/'))) || '';
}

export function startListeningHistory({ player, lib, libs, history, keyOf, onError }) {
  const recorder = new PlayRecorder({ player, history, keyOf, onError });
  const timer = setInterval(() => recorder.tick(), PLAY_TICK_MS);
  player.addEventListener('change', () => recorder.tick());
  globalThis.addEventListener?.('pagehide', () => recorder.close());
  const seen = new Set(); let pending = 0;
  const noteAdded = () => {
    pending = 0;
    const roots = libs.allRoots().map(entry => entry.root), fresh = [];
    for (const item of [...lib.tracks, ...lib.renders]) {
      if (seen.has(item)) continue;
      seen.add(item);
      fresh.push({ key: keyOf(item), root: rootOf(item, roots), fileTime: item.src?.mtime || item.src?.changed || 0 });
    }
    if (fresh.length) history.noteAdded(fresh).catch(onError);
  };
  const soon = () => { pending ||= setTimeout(noteAdded, ADDED_DELAY_MS); };
  lib.addEventListener('change', soon); soon();
  return { recorder, stop() { clearInterval(timer); clearTimeout(pending); } };
}
