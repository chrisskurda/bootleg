// The id of a cover picture; `cover_key` in src-tauri/src/tags.rs must give the same string. The first bytes of a JPEG
// are nearly the same in every file, so samples from the whole picture are hashed (at most 1 KiB, whatever its size).
const SAMPLES = 64, SAMPLE = 16;

export function coverKey(data) {
  let hash = 0x811c9dc5;
  const add = (from, to) => { for (let i = from; i < to; i++) hash = Math.imul(hash ^ data[i], 0x01000193); };
  if (data.length <= SAMPLES * SAMPLE) add(0, data.length);
  else for (let s = 0; s < SAMPLES; s++) { const at = Math.floor(s * (data.length - SAMPLE) / (SAMPLES - 1)); add(at, at + SAMPLE); }
  return data.length + ':h' + (hash >>> 0).toString(16).padStart(8, '0');
}
