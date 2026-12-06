// How a love is kept in a notes record, and how two records of one recording agree on it. A love has a time of its own
// (`loved`, `lovedAt`), so the later choice wins: tags are merged by union, which would bring a removed love back.
// It is also still written as the tag `starred`, which older players, servers and files understand; that mirror stays
// at least until bootleg 0.9.0.
export const LOVED_TAG = 'starred';

const mirrored = (tags, loved) => { const rest = (tags || []).filter(tag => tag !== LOVED_TAG); return loved ? [...rest, LOVED_TAG] : rest; };
/** A record with `loved`, `lovedAt` and the tag in step. One from before loves had times is loved if it has the tag. */
export function withLove(record) {
  const lovedAt = record.lovedAt || 0, tagged = !!record.tags?.includes(LOVED_TAG), loved = lovedAt ? !!record.loved : tagged || !!record.loved;
  return { ...record, loved, lovedAt, tags: mirrored(record.tags, loved) };
}
/** `merged` with the love two records `a` and `b` agree on: the later choice, or either's from before there were times. */
export function mergeLove(merged, a, b) {
  const one = withLove(a), two = withLove(b);
  const later = one.lovedAt === two.lovedAt ? { loved: one.loved || two.loved, lovedAt: one.lovedAt } : one.lovedAt > two.lovedAt ? one : two;
  return { ...merged, loved: later.loved, lovedAt: later.lovedAt, tags: mirrored(merged.tags, later.loved) };
}
/** The tags to show as tags: the love has its heart. */
export const shownTags = tags => (tags || []).filter(tag => tag !== LOVED_TAG);
/** What typed tags and a record's love make together. */
export const keepLove = (typed, record) => (record.loved ? [...typed, LOVED_TAG] : typed);
