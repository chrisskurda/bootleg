// A few workers that read tags (tags-worker.js), so parsing thousands of dropped files does not hold up the page. For files
// the browser holds (File / Blob): they can be handed to a worker as they are. Workers start on first use and go away after
// a while with nothing to do. Returns null where there are no workers; read() rejects if one fails (the caller then reads on the page).
export function makeTagPool({ size = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 4) - 1)), idleMs = 20000 } = {}) {
  if (typeof Worker === 'undefined') return null;
  const workers = [], jobs = new Map(); let n = 0, rr = 0, idleT = 0, broken = false;
  const fail = w => { broken = true; for (const [id, j] of jobs) if (j.w === w) { jobs.delete(id); j.no(new Error('tag worker failed')); } };
  const rest = () => { clearTimeout(idleT); if (!jobs.size) idleT = setTimeout(() => { if (!jobs.size) for (const w of workers.splice(0)) w.terminate(); }, idleMs); };
  const spawn = () => {
    const w = new Worker(new URL('./tags-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => { const j = jobs.get(data.id); if (!j) return; jobs.delete(data.id); data.error ? j.no(new Error(data.error)) : j.ok(data.tags); rest(); };
    w.onerror = w.onmessageerror = () => fail(w);
    return w;
  };
  return {
    get broken() { return broken; },
    read(blob) {
      if (broken) return Promise.reject(new Error('tag workers unavailable'));
      clearTimeout(idleT); let w; try { if (workers.length < size) workers.push(spawn()); w = workers[rr++ % workers.length]; } catch (e) { broken = true; return Promise.reject(e); }
      return new Promise((ok, no) => { const id = ++n; jobs.set(id, { ok, no, w }); w.postMessage({ id, blob }); });
    },
  };
}
