// What the play history and the collected counts add up to, per track key. No DOM here (tested in Node).
import { PlayHistory } from './play-history.js';
import { parseKey } from './sources/annotations.js';

const DAY_MS = 86400000;
export const SERVER_SOURCE = 'server:';
export const serverSource = (pluginId, connId) => `${SERVER_SOURCE}${pluginId}:${connId}`;
/** The server a track key belongs to, as a `plays` source; '' for anything else. */
export const serverOfKey = key => { const m = parseKey(key); return m ? serverSource(m[0], m[1]) : ''; };
const blank = () => ({ plays: 0, skips: 0, lastPlayed: 0, lastSkipped: 0, added: 0, estimated: false });

/**
 * key → { plays, skips, lastPlayed, lastSkipped, added, estimated } (times in ms, 0: never or unknown).
 * `events`: the history; `records`: notes records, whose `plays` list holds totals from sources that give no history;
 * `added`: the history's dates (key → { added, estimated }); `reported`: what was told to servers after the fact
 * (`{ event, source, key, at }`). A play its player told a server itself says so on the event (`told`, ms).
 */
export function playStats({ events = [], records = [], added = new Map(), reported = [] }) {
  const told = new Map();      // source|key → event id → when the server learned of it
  const learn = (source, key, event, at) => { const id = source + '|' + key; (told.get(id) || told.set(id, new Map()).get(id)).set(event, at); };
  for (const mark of reported) learn(mark.source, mark.key, mark.event, mark.at || 0);
  for (const event of events) if (event.type === 'play' && event.told) { const source = serverOfKey(event.key); if (source) learn(source, event.key, event.id, event.told); }
  const counted = (source, key, until) => [...(told.get(source + '|' + key)?.values() || [])].filter(at => at <= until).length;
  const stats = new Map(), of = key => stats.get(key) || stats.set(key, blank()).get(key);
  for (const event of events) {
    const s = of(event.key);
    if (event.type === 'play') { s.plays++; s.lastPlayed = Math.max(s.lastPlayed, event.ts); }
    else if (event.type === 'skip') { s.skips++; s.lastSkipped = Math.max(s.lastSkipped, event.ts); }
  }
  const earlier = (s, when, estimated) => { if (when > 0 && (!s.added || when < s.added)) Object.assign(s, { added: when, estimated }); };
  for (const [key, value] of added) earlier(of(key), value.added, value.estimated);
  for (const record of records) {
    for (const entry of record.plays || []) {
      const s = of(record.key);
      // a server's count includes the plays it had learned of when it was read; the history already holds those
      s.plays += Math.max(0, (entry.count || 0) - (entry.source.startsWith(SERVER_SOURCE) ? counted(entry.source, record.key, entry.collected || 0) : 0));
      s.skips += entry.skips || 0;
      s.lastPlayed = Math.max(s.lastPlayed, entry.lastPlayed || 0);
      s.lastSkipped = Math.max(s.lastSkipped, entry.lastSkipped || 0);
      earlier(s, entry.added, false);
    }
  }
  return stats;
}

/** Keys added in the last `days`, newest first. */
export function addedWithin(stats, days, now = Date.now()) {
  const since = now - days * DAY_MS;
  return [...stats].filter(([, s]) => s.added >= since).sort((a, b) => b[1].added - a[1].added).map(([key]) => key);
}
/** The `count` most played keys, most first; ties go to the one played last. */
export function mostPlayed(stats, count) {
  return [...stats].filter(([, s]) => s.plays > 0).sort((a, b) => b[1].plays - a[1].plays || b[1].lastPlayed - a[1].lastPlayed).slice(0, count).map(([key]) => key);
}

export const SORTS = ['library', 'added', 'plays', 'recent', 'never'];
/** `list` in the order (or, for `never`, the selection) a sort names. Equal values keep the library's order. */
export function sortTracks(list, sort, stats, keyOf) {
  const of = item => stats.get(keyOf(item));
  if (sort === 'never') return list.filter(item => !of(item)?.plays);
  const field = { added: 'added', plays: 'plays', recent: 'lastPlayed' }[sort];
  if (!field) return list;
  return list.map((item, i) => [item, of(item)?.[field] || 0, i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(([item]) => item);
}

const SETTLE_MS = 400;
/** The statistics, kept up with the history and the notes. `version` goes up with every change. */
export class TrackStats extends EventTarget {
  constructor({ history = new PlayHistory(), notes }) {
    super(); Object.assign(this, { history, notes, map: new Map(), version: 0, _timer: 0 });
    const soon = () => { this._timer ||= setTimeout(() => { this._timer = 0; this.refresh().catch(e => console.warn('play statistics', e)); }, SETTLE_MS); };
    history.addEventListener('change', soon); notes.addEventListener('change', soon); soon();
  }
  async refresh() {
    const [events, added, reported, rows] = await Promise.all([this.history.all(), this.history.added(), this.history.reported(), this.notes.b.all()]);
    const records = rows.filter(row => row.key.startsWith('t:')).map(row => row.value);
    this.map = playStats({ events, records, added, reported }); this.version++;
    this.dispatchEvent(new Event('change'));
    return this.map;
  }
  get(key) { return this.map.get(key); }
}
