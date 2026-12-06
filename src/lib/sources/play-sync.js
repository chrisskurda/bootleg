// Play counts and plays, to and from servers whose source plugin offers them:
//   * counts come in with every scan (`playCount`, `lastPlayed`, `skipCount` on an item) and are kept in the notes
//     record's `plays` list, one entry per connection;
//   * plays go out (`reportPlay`), only when the user has turned reporting on, and only plays made since then.
// A server's count includes the plays it has learned of: ones reported from here (marked in the history) and ones a
// player told it itself (the event's `told`). play-stats.js takes those off the count, so nothing is counted twice.
// A play a player has taken on to report (`teller: "player"`) is never reported from here.
import { serverSource } from '../play-stats.js';
import { parseKey } from './annotations.js';

const same = (a, b) => ['count', 'skips', 'lastPlayed'].every(field => (a?.[field] || 0) === (b[field] || 0));

export class PlaySync {
  /** `enabledSince()`: the time (ms) reporting was turned on, or 0 when it is off. */
  constructor({ notes, history, getPlugin, sessionOf, enabledSince = () => 0, now = () => Date.now(), onError = () => {} }) {
    Object.assign(this, { notes, history, getPlugin, sessionOf, enabledSince, now, onError, _chain: Promise.resolve() });
  }
  /** After a scan. `tracks`: `[{ key, item }]` of one connection. Returns how many records changed. */
  async pull(plugin, connId, tracks, label = '') {
    const source = serverSource(plugin.id, connId);
    const records = new Map((await this.notes.b.all()).filter(row => row.key.startsWith('t:')).map(row => [row.value.key, row.value]));
    const changed = [];
    for (const { key, item } of tracks) {
      if (item.playCount === undefined) continue;      // this server (or this item) keeps no count
      const held = records.get(key)?.plays?.find(entry => entry.source === source);
      const entry = { source, label, count: item.playCount || 0, skips: item.skipCount || 0, lastPlayed: item.lastPlayed || null, collected: this.now() };
      if (held ? !same(held, entry) : entry.count || entry.skips || entry.lastPlayed) changed.push({ key, entry });
    }
    if (changed.length) await this.notes.setPlaysMany(changed);
    return changed.length;
  }
  /** Reports plays not yet reported, oldest first. A connection that fails is left for the next time. */
  flush() { this._chain = this._chain.then(() => this._flush()).catch(error => this.onError(String(error.message || error))); return this._chain; }
  async _flush() {
    const since = this.enabledSince(); if (!since) return 0;
    const done = new Set((await this.history.reported()).map(mark => mark.event)), failed = new Set();
    let sent = 0;
    for (const event of await this.history.all()) {
      if (event.type !== 'play' || event.ts < since || done.has(event.id) || event.told || event.teller === 'player') continue;
      const parsed = parseKey(event.key); if (!parsed) continue;
      const [pluginId, connId, itemId] = parsed, source = serverSource(pluginId, connId);
      if (failed.has(source)) continue;
      const plugin = this.getPlugin(pluginId), session = plugin?.reportPlay && this.sessionOf({ plugin: pluginId, conn: connId });
      if (!session) continue;
      try { await plugin.reportPlay(session, itemId, event.startedAt || event.ts); }
      catch (error) { failed.add(source); this.onError(`${plugin.name || pluginId}: could not report a play (${error.message || error})`); continue; }
      await this.history.markReported({ event: event.id, source, key: event.key, at: this.now() });
      sent++;
    }
    return sent;
  }
}

const RETRY_MS = 5 * 60_000, SETTLE_MS = 3000;
/** Reports after the history changes, and now and then for what failed. */
export function startPlayReporting(sync, history) {
  let pending = 0;
  const soon = () => { pending ||= setTimeout(() => { pending = 0; sync.flush(); }, SETTLE_MS); };
  history.addEventListener('change', soon);
  const retry = setInterval(soon, RETRY_MS);
  return { soon, stop() { clearTimeout(pending); clearInterval(retry); } };
}
