# Tags

**Status:** built 2026-12-20 (the Tags page, the vocabulary, write-back to a stem server). Design decisions are the owner's of 2026-12-20; later steps are listed at the end and are not built.

A tag says what a recording is: its genre, style, mood, era, what carries it, how it is built, how it feels. Any recording can have them, whatever its source: a composed stem set, an imported or ripped track, a song on a cloud server.

## Two layers, one vocabulary
| Layer | What it is | Kept in | Can bootleg change it? |
|---|---|---|---|
| Source | what the recording's source says: a stem set's manifest `tags`, a file's or service's `genre` | the source | only if the source keeps tags (the stem server does: `setTags`) |
| Mine | what you add in the notes or on the Tags page | the notes record's `tags` (`bootleg-notes` v1, unchanged) | always |

A recording's tags are the union of both, plus what they imply. The page shows which layer a tag came from; tags that are only implied are searched but not listed on each row.

The **vocabulary** (`src/lib/taxonomy.js`) turns words into tag names: names and aliases of the dictionary (`dnb` = `drum and bass` = `Drum & Bass`), and what a tag implies (liquid → dnb → electronic). The dictionary is bootleg-stemserver's `contracts/tags.json`, served by `GET tags`; bootleg keeps the last copy (`tags.vocabulary` in the settings) and merges several servers' dictionaries. A word it does not know becomes a tag named after it (lowercase, hyphenated) and is never refused, which is the difference from the stem server and Composer, where the dictionary is strict.

## Different sources, different shapes
All sources share one namespace, but each fills different facets: a composed song has feature, form and feel; a ripped commercial song has genre, era and mood (plus the provenance bootleg already keeps); a cloud library has its service's genres. The page lists only the facets that have something in the current result. New facets are dictionary entries, not code.

## Writing back
A source plugin may offer `vocabulary(session)` and `setTags(session, { id, href }, tags)` (the stem server does, at API 2 and, for the audition server, at API 1). When tags typed in the notes of such a song change, the ones its dictionary knows are added to the server's list; words it does not know stay in bootleg. Taking a source's tag off is done with *Untag* on the Tags page, which sets the whole list on the server. Sources that cannot keep tags keep your tags only in bootleg.

## Finding related music
`TagIndex.related`: cosine similarity of tag vectors; each tag weighs `ln(1 + N/count)` (rarer is stronger) times a facet weight (feature 1.5, mood 1.3, style 1.2, feel 1.1, era 1.0, genre 0.8, form 0.8), and implied tags count half.

## Not built yet
Tags in the main search box and on the track, album and playlist views (the Tags page comes first; the owner wants it moved into those places if it works well); tag writing to files or to Subsonic, Jellyfin and Plex; extra facets for commercial music; a tag editor with type-ahead on Now playing.
