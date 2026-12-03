// MD5 (RFC 1321) — needed only for Subsonic's token authentication (token = md5(password + salt)); SubtleCrypto has no MD5.
const K = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
// The message's whole blocks are hashed where they lie (a checksum check reads files of hundreds of MB, on the page);
// only the padded end is copied, and no block allocates.
export function md5(input) {
  const msg = typeof input === 'string' ? new TextEncoder().encode(input) : input, n = msg.length, rest = n % 64, whole = n - rest, tail = new Uint8Array(rest < 56 ? 64 : 128); tail.set(msg.subarray(whole, n)); tail[rest] = 0x80;
  const dv = new DataView(tail.buffer); dv.setUint32(tail.length - 8, (n * 8) >>> 0, true); dv.setUint32(tail.length - 4, Math.floor(n * 8 / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476; const M = new Int32Array(16);
  const run = (u, from, to) => {
    for (let o = from; o < to; o += 64) {
      for (let i = 0, j = o; i < 16; i++, j += 4) M[i] = u[j] | (u[j + 1] << 8) | (u[j + 2] << 16) | (u[j + 3] << 24);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g; if (i < 16) { F = (B & C) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; } else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; } else { F = C ^ (B | ~D); g = (7 * i) & 15; }
        F = (F + A + K[i] + M[g]) | 0; A = D; D = C; C = B; const s = S[((i >> 4) << 2) | (i & 3)]; B = (B + ((F << s) | (F >>> (32 - s)))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
  };
  run(msg, 0, whole); run(tail, 0, tail.length);
  const out = new Uint8Array(16), ov = new DataView(out.buffer); [a0, b0, c0, d0].forEach((v, i) => ov.setUint32(i * 4, v >>> 0, true)); return [...out].map(b => b.toString(16).padStart(2, '0')).join('');
}
