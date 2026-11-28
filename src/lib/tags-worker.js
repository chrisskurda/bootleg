// Reads a file's tags off the main thread (web build: tags-pool.js). In: { id, blob }. Out: { id, tags } or { id, error }.
import { readTags, blobReader } from './tags.js';
onmessage = async ({ data: { id, blob } }) => {
  try { const tags = await readTags(blobReader(blob)); postMessage({ id, tags }); }
  catch (e) { postMessage({ id, error: String(e?.message || e) }); }
};
