/**
 * A small QR code encoder: byte mode, error correction level L, versions 1-5 (up to 106 bytes), mask 0. Enough for the pairing link of
 * the notebook sync (`lingolens://sync?k=<43 characters>`); no dependency. Every version here is a single Reed-Solomon block.
 * Returns the modules as rows of booleans (true = dark), without the quiet zone.
 */

/** version -> [data codewords, error-correction codewords] at level L */
const CAPACITY: Record<number, [number, number]> = { 1: [19, 7], 2: [34, 10], 3: [55, 15], 4: [80, 20], 5: [108, 26] };

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsRemainder(data: number[], ec: number): number[] {
  let gen = [1];
  for (let i = 0; i < ec; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= mul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const rem: number[] = new Array(ec).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift()!;
    rem.push(0);
    for (let j = 0; j < ec; j++) rem[j] ^= mul(gen[j + 1], factor);
  }
  return rem;
}

/** 15 format bits for level L and the given mask (BCH(15,5), then XOR 0x5412). */
export function formatBits(mask: number): number {
  const data = (1 << 3) | mask; // level L = 01
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

export function qrMatrix(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 0;
  for (let v = 1; v <= 5; v++) if (4 + 8 + 8 * bytes.length <= CAPACITY[v][0] * 8) { version = v; break; }
  if (!version) throw new Error('Nội dung quá dài cho mã QR.');
  const [dataCw, ecCw] = CAPACITY[version];

  // bit stream: mode 0100, length (8 bits), bytes, terminator, padding
  const bits: number[] = [];
  const put = (value: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < dataCw; pad ^= 0xec ^ 0x11) data.push(pad);
  const codewords = [...data, ...rsRemainder(data, ecCw)];

  const size = 17 + 4 * version;
  const m: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => {
    m[y][x] = dark;
    fn[y][x] = true;
  };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0); // timing
    set(i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, d !== 2 && d !== 4);
      }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  if (version >= 2) {
    const c = size - 7; // alignment pattern at (c, c); the other two combinations would overlap the finders
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(c + dx, c + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }

  const fb = formatBits(0);
  const bit = (i: number) => ((fb >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true); // the always-dark module

  // data, zigzag from the bottom right, two columns at a time, skipping the timing column
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fn[y][x] && i < codewords.length * 8) {
          m[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          i++;
        }
      }
    }
  }
  // mask 0: invert the data modules where (x + y) is even
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && (x + y) % 2 === 0) m[y][x] = !m[y][x];
  return m;
}

/** Test helper: reads a matrix back (undo the mask, walk the zigzag, check the error correction) and returns the text. */
export function qrDecode(m: boolean[][]): string {
  const size = m.length;
  const version = (size - 17) / 4;
  const [dataCw, ecCw] = CAPACITY[version];
  // rebuild the function-module map by encoding an empty payload of the same version
  const fn: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (x: number, y: number) => void (fn[y][x] = true);
  for (let k = 0; k < size; k++) {
    mark(6, k);
    mark(k, 6);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) if (cx + dx >= 0 && cy + dy >= 0 && cx + dx < size && cy + dy < size) mark(cx + dx, cy + dy);
  if (version >= 2) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) mark(size - 7 + dx, size - 7 + dy);
  for (let k = 0; k <= 8; k++) {
    mark(8, k);
    mark(k, 8);
  }
  for (let k = 0; k < 8; k++) {
    mark(size - 1 - k, 8);
    mark(8, size - 1 - k);
  }
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++)
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fn[y][x]) bits.push((m[y][x] !== ((x + y) % 2 === 0) ? 1 : 0));
      }
  }
  const cw: number[] = [];
  for (let k = 0; k < (dataCw + ecCw) * 8; k += 8) cw.push(parseInt(bits.slice(k, k + 8).join(''), 2));
  const data = cw.slice(0, dataCw);
  if (rsRemainder(data, ecCw).join() !== cw.slice(dataCw).join()) throw new Error('error-correction bytes do not match');
  const stream = data.map((b) => b.toString(2).padStart(8, '0')).join('');
  if (stream.slice(0, 4) !== '0100') throw new Error('not byte mode');
  const n = parseInt(stream.slice(4, 12), 2);
  const out: number[] = [];
  for (let k = 0; k < n; k++) out.push(parseInt(stream.slice(12 + 8 * k, 20 + 8 * k), 2));
  return new TextDecoder().decode(new Uint8Array(out));
}
