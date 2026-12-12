// What recordings and photos say about themselves, for performances (docs/PERFORMANCES.md): when they started, on what,
// and where. Pure readers over a range reader ({ size, read(offset, length) → Uint8Array }), no DOM:
//   WAV (field recorders): fmt, BWF `bext` (origination date/time, time reference, originator) and iXML (project, scene, take, note, track names)
//   MP4 / MOV / M4A (phones, cameras): creation time, duration, location (©xyz / ISO 6709), make and model
//   JPEG (photos): EXIF date taken (+ offset), make, model, GPS
// Each returns { kind, start (ms) | null, end | null, duration, geo | null, device, geoRanges, ... } or null when it can't tell.
// geoRanges: [offset, length] byte ranges in the file that hold location; zeroing them removes it and leaves the file valid
// (shares and packs do that unless location sharing is on).

const td = new TextDecoder('latin1'), utf8 = new TextDecoder('utf-8');
const str = (b, o, n) => td.decode(b.subarray(o, o + n)).replace(/\0[\s\S]*$/, '').trim();
const u32le = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
const u16le = (b, o) => b[o] | b[o + 1] << 8;
const u32be = (b, o) => (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0;
const u64be = (b, o) => u32be(b, o) * 2 ** 32 + u32be(b, o + 4);

export const AUDIO_EXT = /\.(wav|bwf|flac|mp3|m4a|aac|ogg|opus|aif|aiff)$/i, VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm)$/i, PHOTO_EXT = /\.(jpe?g|png|heic|heif|webp)$/i;
export const kindOf = name => PHOTO_EXT.test(name) ? 'photo' : VIDEO_EXT.test(name) ? 'video' : AUDIO_EXT.test(name) ? 'audio' : '';

// ISO 6709 "+40.7128-074.0060+010.000/" → { lat, lon }
export function iso6709(s) { const m = /([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(String(s || '')); return m ? { lat: +m[1], lon: +m[2] } : null; }
// "2026:11:27 21:40:05" (+ "-06:00") or "2026-11-27" "21:40:05" → ms; local time when no offset is given
export function parseStamp(date, time = '', offset = '') {
  const d = /(\d{4})[-:/](\d{2})[-:/](\d{2})(?:[ T](\d{2})[:.-](\d{2})(?:[:.-](\d{2}))?)?/.exec(`${date} ${time}`.trim()); if (!d) return null;
  const [y, mo, da] = [+d[1], +d[2], +d[3]], tm = d[4] ? [+d[4], +d[5], +(d[6] || 0)] : /(\d{2})[:.-](\d{2})(?:[:.-](\d{2}))?/.exec(time)?.slice(1).map(Number) || [0, 0, 0];
  if (!y || !mo || !da) return null;
  const o = /([+-])(\d{2}):?(\d{2})/.exec(offset || '');
  if (o) return Date.UTC(y, mo - 1, da, tm[0], tm[1], tm[2] || 0) - (o[1] === '-' ? -1 : 1) * (+o[2] * 60 + +o[3]) * 60000;
  return new Date(y, mo - 1, da, tm[0], tm[1], tm[2] || 0).getTime();
}

// ------------------------------------------------------------------ WAV / BWF / iXML
export async function readWav(r) {
  const h = await r.read(0, 12); if (h.length < 12 || str(h, 0, 4) !== 'RIFF' && str(h, 0, 4) !== 'RF64' || str(h, 8, 4) !== 'WAVE') return null;
  const out = { kind: 'audio', format: 'WAV', start: null, end: null, duration: 0, geo: null, device: '', rate: 0, bits: 0, channels: 0, bext: null, ixml: null };
  let off = 12, dataBytes = 0;
  for (let n = 0; n < 64 && off + 8 <= r.size; n++) {
    const c = await r.read(off, 8), id = td.decode(c.subarray(0, 4)), size = u32le(c, 4), body = off + 8;
    if (id === 'fmt ') { const f = await r.read(body, Math.min(size, 40)); out.channels = u16le(f, 2); out.rate = u32le(f, 4); out.bits = u16le(f, 14); }
    else if (id === 'data') dataBytes = size === 0xffffffff ? r.size - body : size;
    else if (id === 'bext' && size >= 346) {
      const b = await r.read(body, Math.min(size, 602)), tref = u32le(b, 338) + u32le(b, 342) * 2 ** 32;
      out.bext = { description: str(b, 0, 256), originator: str(b, 256, 32), reference: str(b, 288, 32), date: str(b, 320, 10), time: str(b, 330, 8), timeReference: tref };
      out.device ||= out.bext.originator; out.start = parseStamp(out.bext.date, out.bext.time);
    } else if (id === 'iXML' && size < 256 * 1024) {
      const x = utf8.decode(await r.read(body, size)), tag = t => (new RegExp(`<${t}>([^<]*)</${t}>`, 'i').exec(x) || [])[1]?.trim() || '';
      out.ixml = { project: tag('PROJECT'), scene: tag('SCENE'), take: tag('TAKE'), note: tag('NOTE'), tape: tag('TAPE'), tracks: [...x.matchAll(/<NAME>([^<]*)<\/NAME>/gi)].map(m => m[1].trim()).filter(Boolean) };
    }
    off = body + size + (size & 1); if (size === 0xffffffff) break;
  }
  if (out.rate && out.channels && out.bits && dataBytes) out.duration = dataBytes / (out.rate * out.channels * out.bits / 8);
  if (out.start != null && out.duration) out.end = out.start + out.duration * 1000;
  return out;
}

// ------------------------------------------------------------------ MP4 / MOV / M4A
const MAC_EPOCH = Date.UTC(1904, 0, 1);
async function boxes(r, start, end, depth, visit) {
  let off = start;
  for (let n = 0; n < 512 && off + 8 <= end; n++) {
    const h = await r.read(off, 16); if (h.length < 8) return;
    let size = u32be(h, 0), hdr = 8; const type = td.decode(h.subarray(4, 8));
    if (size === 1) { size = u64be(h, 8); hdr = 16; } else if (size === 0) size = end - off;
    if (size < hdr) return;
    await visit(type, off + hdr, Math.min(off + size, end), depth);      // a box that claims more than its parent holds is cut off there
    off += size;
  }
}
export async function readMp4(r) {
  const head = await r.read(0, 12); if (head.length < 12 || td.decode(head.subarray(4, 8)) !== 'ftyp') return null;
  const out = { kind: 'video', format: td.decode(head.subarray(8, 12)).trim(), start: null, end: null, duration: 0, geo: null, device: '', make: '', model: '', hasVideo: false, geoRanges: [] };
  const keys = []; let creation = '';
  const visit = async (type, s, e, depth) => {
    if (['moov', 'trak', 'mdia', 'udta', 'minf'].includes(type) && depth < 6) return boxes(r, s, e, depth + 1, visit);
    if (type === 'meta' && depth < 6) { const v = await r.read(s, 8); const skip = td.decode(v.subarray(4, 8)) === 'hdlr' ? 0 : 4; return boxes(r, s + skip, e, depth + 1, visit); }      // QuickTime meta has no version/flags; ISO meta does
    if (type === 'mvhd') { const b = await r.read(s, 32); const v1 = b[0] === 1; const ct = v1 ? u64be(b, 4) : u32be(b, 4), scale = u32be(b, v1 ? 20 : 12), dur = v1 ? u64be(b, 24) : u32be(b, 16); if (ct) out.start = MAC_EPOCH + ct * 1000; if (scale) out.duration = dur / scale; }
    else if (type === 'hdlr') { const b = await r.read(s, 12); if (td.decode(b.subarray(8, 12)) === 'vide') out.hasVideo = true; }
    else if (type === '©xyz') { const b = await r.read(s, Math.min(e - s, 64)); out.geo ||= iso6709(td.decode(b.subarray(4))); if (e - s > 4) out.geoRanges.push([s + 4, e - s - 4]); }
    else if (type === '©mak') { const b = await r.read(s, Math.min(e - s, 128)); out.make ||= str(b, 4, 120); }
    else if (type === '©mod') { const b = await r.read(s, Math.min(e - s, 128)); out.model ||= str(b, 4, 120); }
    else if (type === 'keys') { const b = await r.read(s, Math.min(e - s, 8192)); let o = 8; for (let i = 0, n = u32be(b, 4); i < n && o + 8 <= b.length; i++) { const ks = u32be(b, o); if (ks < 8) break; keys.push(utf8.decode(b.subarray(o + 8, o + ks))); o += ks; } }
    else if (type === 'ilst' && keys.length) await boxes(r, s, e, depth + 1, async (t, is, ie) => {
      const idx = ((t.charCodeAt(0) << 24) | (t.charCodeAt(1) << 16) | (t.charCodeAt(2) << 8) | t.charCodeAt(3)) - 1, key = keys[idx]; if (!key) return;      // ilst items are named by their 1-based index into keys
      const b = await r.read(is, Math.min(ie - is, 512)), v = utf8.decode(b.subarray(16, Math.min(b.length, u32be(b, 0)))).replace(/\0+$/, '');      // the 'data' box: size, 'data', type, locale, value
      if (key.endsWith('location.ISO6709')) { out.geo ||= iso6709(v); const n = Math.min(u32be(b, 0), ie - is) - 16; if (n > 0) out.geoRanges.push([is + 16, n]); } else if (key.endsWith('.make')) out.make ||= v; else if (key.endsWith('.model')) out.model ||= v; else if (key.endsWith('.creationdate')) creation = v;
    });
  };
  await boxes(r, 0, r.size, 0, visit);
  // the phone's own creation date carries the local offset ("2026-11-27T21:40:05-0600"): better than mvhd (UTC, often the encode time)
  if (creation) { const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})([+-]\d{2}:?\d{2})?/.exec(creation); if (m) out.start = parseStamp(m[1], m[2], m[3] || ''); }
  if (!out.hasVideo) out.kind = 'audio';
  out.device = [out.make, out.model].filter(Boolean).join(' ');
  if (out.start != null && out.duration) out.end = out.start + out.duration * 1000;
  return out;
}

// ------------------------------------------------------------------ JPEG EXIF
export async function readJpeg(r) {
  const b = await r.read(0, Math.min(r.size, 128 * 1024)); if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out = { kind: 'photo', start: null, end: null, duration: 0, geo: null, device: '', make: '', model: '', width: 0, height: 0, geoRanges: [] };
  let o = 2;
  while (o + 4 < b.length) {
    if (b[o] !== 0xff) break; const mk = b[o + 1], len = b[o + 2] << 8 | b[o + 3];
    if (mk === 0xe1 && str(b, o + 4, 4) === 'Exif') exif(b.subarray(o + 10, o + 2 + len), out, o + 10);
    else if (mk === 0xe1 && str(b, o + 4, XMP_ID.length) === XMP_ID) {      // XMP can carry the same location as EXIF
      if (o + 2 + len > b.length) throw new Error('the photo\'s XMP block is too long to check for location');
      xmp(b, o + 4 + XMP_ID.length + 1, o + 2 + len, out);
    }
    if (mk === 0xda) break; o += 2 + len;
  }
  out.device = [out.make, out.model].filter(Boolean).join(' ');
  return out;
}
const XMP_ID = 'http://ns.adobe.com/xap/1.0/';
// The values of exif:GPS… properties in an XMP packet (as attributes or elements): zeroed along with the EXIF GPS directory
function xmp(b, from, to, out) {
  const text = td.decode(b.subarray(from, to));      // latin1: one character per byte, so offsets carry over
  for (const m of text.matchAll(/exif:GPS\w+\s*=\s*"([^"]*)"|<exif:GPS(\w+)[^>]*>([\s\S]*?)<\/exif:GPS\2>/g)) {
    const v = m[1] ?? m[3], at = m.index + m[0].indexOf(v, m[1] !== undefined ? m[0].indexOf('=') : m[0].indexOf('>'));
    if (v.length) out.geoRanges.push([from + at, v.length]);
  }
}
function exif(t, out, base = 0) {
  const le = t[0] === 0x49, u16 = o => le ? t[o] | t[o + 1] << 8 : t[o] << 8 | t[o + 1], u32 = o => (le ? t[o] | t[o + 1] << 8 | t[o + 2] << 16 | t[o + 3] << 24 : t[o] << 24 | t[o + 1] << 16 | t[o + 2] << 8 | t[o + 3]) >>> 0;
  const SZ = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const ifd = off => { const m = new Map(); if (off + 2 > t.length) return m; const n = u16(off); for (let i = 0; i < n; i++) { const e = off + 2 + i * 12; if (e + 12 > t.length) break; const tag = u16(e), type = u16(e + 2), cnt = u32(e + 4), size = (SZ[type] || 1) * cnt, vo = size > 4 ? u32(e + 8) : e + 8; m.set(tag, { type, cnt, vo }); } return m; };
  const ascii = v => v ? str(t, v.vo, v.cnt) : '', rat = (vo, i) => { const d = u32(vo + i * 8 + 4); return d ? u32(vo + i * 8) / d : 0; };
  const ifd0 = ifd(u32(4)); out.make = ascii(ifd0.get(0x010f)); out.model = ascii(ifd0.get(0x0110));
  let date = ascii(ifd0.get(0x0132)), offset = '';
  const ex = ifd0.get(0x8769); if (ex) { const e = ifd(u32(ex.vo)); date = ascii(e.get(0x9003)) || date; offset = ascii(e.get(0x9011)) || ascii(e.get(0x9010)); out.width = e.get(0xa002) ? (e.get(0xa002).type === 3 ? u16(e.get(0xa002).vo) : u32(e.get(0xa002).vo)) : 0; out.height = e.get(0xa003) ? (e.get(0xa003).type === 3 ? u16(e.get(0xa003).vo) : u32(e.get(0xa003).vo)) : 0; }
  if (date) out.start = parseStamp(date.slice(0, 10), date.slice(11), offset);
  const gp = ifd0.get(0x8825);
  if (gp) {      // the GPS directory and every value it points to: what a pack zeroes when location stays private
    // never past the EXIF block: a damaged count must not blank the picture itself in the copy
    const range = (o, len) => { const n = Math.min(len, t.length - o); if (n > 0) out.geoRanges.push([base + o, n]); };
    const go = u32(gp.vo), n = go + 2 <= t.length ? u16(go) : 0; range(go, 2 + 12 * n + 4);
    for (let i = 0; i < n; i++) { const e = go + 2 + i * 12; if (e + 12 > t.length) break; const size = (SZ[u16(e + 2)] || 1) * u32(e + 4); if (size > 4) range(u32(e + 8), size); }
  }
  if (gp) { const g = ifd(u32(gp.vo)), la = g.get(2), lo = g.get(4); if (la && lo) { const dms = v => rat(v.vo, 0) + rat(v.vo, 1) / 60 + rat(v.vo, 2) / 3600; let lat = dms(la), lon = dms(lo); if (ascii(g.get(1)) === 'S') lat = -lat; if (ascii(g.get(3)) === 'W') lon = -lon; if (lat || lon) out.geo = { lat: +lat.toFixed(6), lon: +lon.toFixed(6) }; } }
}

// The byte ranges holding location in a file (JPEG GPS, MP4/MOV/M4A location), for a copy with it zeroed
// Throws when the file can't be read: "no location found" must never stand for "couldn't look" in a copy being shared.
export async function locationRanges(name, reader) { return (await parseMedia(name, reader))?.geoRanges || []; }
// Zero those ranges in a buffer (tests, and small files patched in the page)
export function zeroRanges(buf, ranges) { const b = buf.slice(); for (const [o, n] of ranges) b.fill(0, o, Math.min(b.length, o + n)); return b; }

// Whichever reader fits the file
async function parseMedia(name, reader) {
  if (/\.(wav|bwf)$/i.test(name)) return readWav(reader);
  if (/\.(mp4|m4v|mov|m4a|3gp)$/i.test(name)) return readMp4(reader);
  if (/\.jpe?g$/i.test(name)) return readJpeg(reader);
  return null;
}
export async function readMedia(name, reader) {
  try { return await parseMedia(name, reader); } catch { return null; }      // unreadable: no metadata
}
