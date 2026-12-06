// The play and skip rule, and following one player through it. The rule is written in bootleg-pod's device format (§6,
// "Plays and skips"); bootleg-pod implements it in Rust, and both pass the cases in vendor/bootleg-listening.

/** Under this much heard (seconds), leaving a track reports nothing. */
export const MIN_HEARD = 2;
/** A long track counts as played after this much, whatever its length. */
export const MAX_NEEDED = 240;
const SLACK = 1;      // seconds: a position report may be late
const TOP = 2;        // a position below this, after being further on, is the track starting over

/** Seconds that must be heard of a track of `duration` seconds (unknown: 0) for it to count as played. */
export const needed = duration => (duration > 0 ? Math.min(duration / 2, MAX_NEEDED) : MAX_NEEDED);

/** What leaving a track makes of it: `'play'`, `'skip'` or null. */
export function outcome(heard, duration, complete) {
  if ((heard > 0 && heard >= needed(duration)) || (!(duration > 0) && complete)) return 'play';
  return heard < MIN_HEARD ? null : 'skip';
}

/**
 * Follows what a player plays. Call `tick` often with its state. It returns the events of that report:
 *   `started`: a listen that has just begun to be heard
 *   `counted`: a listen that has just been heard enough (`neededFor`)
 *   `ended`:   `{ listen, complete }`, a listen that is over (another item, or the same one from the top again)
 * A listen is `{ item, duration, startedAt (ms), heard (seconds), counted }`.
 */
export class ListenTracker {
  constructor({ now = () => Date.now(), neededFor = needed } = {}) { Object.assign(this, { now, neededFor, cur: null }); }
  tick(item, pos, playing, duration = item?.duration) {
    const at = this.now(), events = {};
    if (this.cur && this.cur.item !== item) events.ended = this.close();
    // stopped where it ends (the last of a queue): over now, not when something else is chosen
    if (this.cur && !playing && this.cur.playing && this._ranOut(this.cur)) events.ended = this.close();
    if (!this.cur) {
      if (!item) return events;
      this.cur = { item, duration: 0, startedAt: at, heard: 0, counted: false, started: false, lastPos: pos, lastAt: at, playing: false };
    }
    let listen = this.cur;
    if (duration > 0) listen.duration = duration;
    if (playing) {
      if (listen.counted && pos + SLACK < listen.lastPos && pos < TOP) {
        events.ended = { listen, complete: listen.lastPos + TOP >= listen.duration };
        listen = this.cur = { ...listen, startedAt: at, heard: 0, counted: false, started: false, lastPos: pos };
      }
      const moved = pos - listen.lastPos;
      if (moved > 0 && moved <= (at - listen.lastAt) / 1000 * 2 + SLACK) listen.heard += moved;
      if (!listen.started) { listen.started = true; listen.startedAt = at; events.started = listen; }
      if (!listen.counted && listen.heard > 0 && listen.heard >= this.neededFor(listen.duration)) { listen.counted = true; events.counted = listen; }
    }
    Object.assign(listen, { lastPos: pos, lastAt: at, playing });
    return events;
  }
  /** Whether the end was no further off at the last report than the time since. */
  _ranOut(listen) { return listen.duration > 0 && listen.duration - listen.lastPos <= (this.now() - listen.lastAt) / 1000 + SLACK; }
  /** Ends the current listen. It was complete if it was playing and the end was no further off than the time since. */
  close() {
    const listen = this.cur; this.cur = null;
    if (!listen?.started) return undefined;
    const complete = listen.playing && this._ranOut(listen), left = listen.duration - listen.lastPos;
    if (complete && left > 0) listen.heard += left;
    return { listen, complete };
  }
}

const loveListeners = new Set();
/** The user loved, or stopped loving, a track here. */
export function announceLove(item, loved) { for (const listener of loveListeners) Promise.resolve().then(() => listener(item, loved)).catch(e => console.warn('love listener', e)); }

/** The part of this module a plugin gets (docs/PLUGIN-SPEC.md §6). `onLove(fn(item, loved))` returns how to stop. */
export const listening = {
  tracker: options => new ListenTracker(options), needed, outcome,
  onLove: listener => { loveListeners.add(listener); return () => loveListeners.delete(listener); },
};
