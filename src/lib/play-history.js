// Play history: every play and skip, one entry each, only ever added to (docs/PLAY-HISTORY.md). It is kept apart from
// the notes records on purpose: a ratings merge compares a record's `updated` time, and listening must not move it.
// It also holds the player events bootleg could not apply, because a player's copy is removed once it has been read.
// Backends: memory (tests, self-test) or IndexedDB.

export const EVENTS = 'events', HELD = 'held', ADDED = 'added', ROOTS = 'roots', META = 'meta', REPORTED = 'reported';
const STORES = [EVENTS, HELD, ADDED, ROOTS, META, REPORTED];
const DB_NAME = 'bootleg-plays', DB_VERSION = 3;

export class MemoryHistoryBackend {
  constructor() { this.stores = Object.fromEntries(STORES.map(store => [store, new Map()])); }
  /** Adds what isn't there yet (by `id`); returns how many were new. */
  async add(store, items) {
    const held = this.stores[store], before = held.size;
    for (const item of items) if (!held.has(item.id)) held.set(item.id, structuredClone(item));
    return held.size - before;
  }
  async all(store) { return structuredClone([...this.stores[store].values()]); }
  async replace(store, item, oldId) { this.stores[store].delete(oldId); this.stores[store].set(item.id, structuredClone(item)); }
  async clear(store) { this.stores[store].clear(); }
}

export class IdbHistoryBackend {
  constructor(name = DB_NAME) {
    this.db = new Promise((ok, no) => {
      const request = indexedDB.open(name, DB_VERSION);
      request.onupgradeneeded = () => { for (const store of STORES) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: 'id' }); };
      request.onsuccess = () => ok(request.result); request.onerror = () => no(request.error);
    });
  }
  // Resolves when the transaction has completed, not when a request succeeds: a caller removes the player's copy next.
  async _run(store, mode, work) {
    const db = await this.db;
    return new Promise((ok, no) => {
      const tx = db.transaction(store, mode), result = work(tx.objectStore(store));
      tx.oncomplete = () => ok(result()); tx.onerror = () => no(tx.error); tx.onabort = () => no(tx.error || new Error('play history write aborted'));
    });
  }
  add(store, items) {
    return this._run(store, 'readwrite', objects => {
      let added = 0;
      for (const item of items) {
        const found = objects.getKey(item.id);
        found.onsuccess = () => { if (found.result === undefined) { objects.put(item); added++; } };
      }
      return () => added;
    });
  }
  all(store) { return this._run(store, 'readonly', objects => { const request = objects.getAll(); return () => request.result; }); }
  clear(store) { return this._run(store, 'readwrite', objects => { objects.clear(); return () => undefined; }); }
  replace(store, item, oldId) { return this._run(store, 'readwrite', objects => { objects.delete(oldId); objects.put(item); return () => undefined; }); }
}

const text = value => (typeof value === 'string' ? value : '');
// The same event read twice (an ack that failed, a notes file imported again) has the same id, so it is stored once.
const eventId = event => `${event.ts}|${event.type}|${event.key}`;

/** A player's outbox file is named `<player id>-<unix ms>.jsonl` (device format §6). */
export const playerOfFile = file => /([^/\\]+)-\d+\.jsonl$/.exec(text(file))?.[1] || '';

/** A history entry from a play or skip, or null. Fields this version doesn't know are kept. */
export function historyEntry(raw, player = '') {
  const key = text(raw?.key) || text(raw?.track), type = raw?.type, ts = Number(raw?.ts);
  if (!key || (type !== 'play' && type !== 'skip') || !Number.isFinite(ts) || ts <= 0) return null;
  const { track, id, ...rest } = raw;
  const entry = { ...rest, key, type, ts, player: text(raw.player) || player };
  return { ...entry, id: eventId(entry) };
}

const heldEntry = (event, player) => ({ id: JSON.stringify([player, event]), player, event });

export class PlayHistory extends EventTarget {
  constructor(backend = new MemoryHistoryBackend()) { super(); this.backend = backend; }
  async _add(store, items) {
    const unique = [...new Map(items.map(item => [item.id, item])).values()];      // IndexedDB would count a repeat twice
    const added = unique.length ? await this.backend.add(store, unique) : 0;
    if (added) this.dispatchEvent(new CustomEvent('change'));
    return added;
  }
  /** Stores plays and skips (`{ ts, type, key or track, … }`); returns how many were new. */
  record(events, player = '') { return this._add(EVENTS, events.map(event => historyEntry(event, player)).filter(Boolean)); }
  /** Keeps player events that could not be applied, exactly as the player wrote them. */
  hold(events, player = '') { return this._add(HELD, events.map(event => heldEntry(event, player))); }
  /** Writes over the entry with the same id (this computer's listen, once it is over). */
  async amend(entry) { await this.backend.replace(EVENTS, entry, entry.id); this.dispatchEvent(new CustomEvent('change')); }
  /** The id this installation's own listening is recorded under, made once. */
  deviceId() {
    this._deviceId ||= (async () => {
      await this.backend.add(META, [{ id: 'device', value: 'desktop-' + Math.random().toString(36).slice(2, 10) }]);
      return (await this.backend.all(META)).find(entry => entry.id === 'device').value;
    })();
    return this._deviceId;
  }
  /**
   * Notes when tracks first appeared (`[{ key, root, fileTime }]`); a key already noted keeps its date. While a library
   * root is new to the history (this run), its tracks take their file's time, marked estimated: they were there before
   * anyone was counting. Anything that appears later is dated now.
   */
  async noteAdded(items, now = Date.now()) {
    this._adopting ||= new Set();
    const known = new Set((await this.backend.all(ROOTS)).map(root => root.id));
    const roots = [...new Set(items.map(item => item.root).filter(root => root && !known.has(root)))];
    for (const root of roots) this._adopting.add(root);
    const entries = items.map(({ key, root, fileTime }) => {
      const estimated = this._adopting.has(root) && fileTime > 0 && fileTime < now;
      return { id: key, added: estimated ? fileTime : now, estimated };
    });
    const added = await this._add(ADDED, entries);
    await this._add(ROOTS, roots.map(id => ({ id })));
    return added;
  }
  /** key → { added (ms), estimated } */
  async added() { return new Map((await this.backend.all(ADDED)).map(({ id, added, estimated }) => [id, { added, estimated }])); }
  /** Keeps the earlier date of the two. */
  async _keepAdded(entry, oldId = entry.id) {
    const held = (await this.backend.all(ADDED)).find(other => other.id === entry.id);
    const kept = held && held.added <= entry.added ? held : entry;
    await this.backend.replace(ADDED, kept, oldId);
  }
  /** Every play and skip, oldest first. */
  async all() { return (await this.backend.all(EVENTS)).sort((a, b) => a.ts - b.ts); }
  async held() { return this.backend.all(HELD); }
  /** Moves entries to new track keys (`[[old, new]]`), as the notes records move. */
  async rekey(pairs) {
    const moves = new Map(pairs);
    for (const entry of await this.backend.all(EVENTS)) {
      if (!moves.has(entry.key)) continue;
      const moved = { ...entry, key: moves.get(entry.key) };
      await this.backend.replace(EVENTS, { ...moved, id: eventId(moved) }, entry.id);
    }
    for (const entry of await this.backend.all(ADDED)) if (moves.has(entry.id)) await this._keepAdded({ ...entry, id: moves.get(entry.id) }, entry.id);
  }
  /** Deletes every play, skip and held event. Dates added and this installation's id stay. */
  async clear() { for (const store of [EVENTS, HELD, REPORTED]) await this.backend.clear(store); this.dispatchEvent(new CustomEvent('change')); }
  /** Plays a server has been told of since they were recorded: `{ event, source, key, at }`. */
  async reported() { return this.backend.all(REPORTED); }
  async markReported({ event, source, key, at = Date.now() }) {
    if (await this.backend.add(REPORTED, [{ id: source + '|' + event, event, source, key, at }])) this.dispatchEvent(new CustomEvent('change'));
  }
  /** The history part of a notes file: an additive `history` field of bootleg-notes v1. */
  async export() {
    const reported = (await this.reported()).map(({ event, source, key, at }) => ({ event, source, key, at }));
    const held = (await this.held()).map(({ player, event }) => ({ player, event }));
    const added = [...await this.added()].map(([key, value]) => ({ key, ...value }));
    return { events: await this.all(), held, added, reported };
  }
  async import(part) {
    const events = Array.isArray(part?.events) ? part.events : [], held = Array.isArray(part?.held) ? part.held : [];
    const added = await this.record(events);
    await this._add(HELD, held.filter(h => h?.event && typeof h.event === 'object').map(h => heldEntry(h.event, text(h.player))));
    for (const e of Array.isArray(part?.added) ? part.added : []) {
      if (text(e?.key) && e.added > 0) await this._keepAdded({ id: e.key, added: e.added, estimated: !!e.estimated });
    }
    for (const mark of Array.isArray(part?.reported) ? part.reported : []) {
      if (text(mark?.event) && text(mark.source) && text(mark.key)) await this.markReported(mark);
    }
    return { added };
  }
}
