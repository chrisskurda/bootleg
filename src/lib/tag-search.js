// Tag words in the main search box: `#dnb`, `tag:dnb`, `tag:"drum and bass"`, and `-#dark` / `-tag:dark` to leave one out. The rest
// of the box is searched as before. Tags are read through the vocabulary, so `#drum-and-bass` finds what is tagged dnb.
const TERM = /(^|\s)(-?)(?:#|tag:)(?:"([^"]+)"|([^\s"]+))/gi;

/** → { rest: the box without tag words, all: [words to require], none: [words to leave out] } */
export function parseTagTerms(q) {
  const all = [], none = [];
  const rest = String(q || '').replace(TERM, (m, lead, neg, quoted, bare) => { (neg ? none : all).push((quoted || bare).replace(/_/g, ' ')); return lead; }).replace(/\s+/g, ' ').trim();
  return { rest, all, none };
}
export const hasTagTerms = terms => terms.all.length > 0 || terms.none.length > 0;

/** The keys of the recordings that match the tag words, or null when there are none (or the index is not built yet). */
export function matchingKeys(catalog, terms) {
  if (!hasTagTerms(terms) || !catalog) return null; const ix = catalog.now(); if (!ix) return null;
  return new Set(ix.query({ all: terms.all, none: terms.none }).map(e => e.key));
}
