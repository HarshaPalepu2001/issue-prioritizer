// Pure-JS standard QR Code (ISO/IEC 18004) generator in Byte mode, ECC Level M.
// Supports Versions 1..20 (up to 666 UTF-8 bytes) with zero external dependencies
// so Forge Custom UI never sends capability URLs to third-party QR services.

// Total codewords and EC codewords per block for Versions 1..20 at ECC Level M.
// [totalDataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
const SPEC_M = [
  null,
  [16, 10, 1, 16, 0, 0],
  [28, 16, 1, 28, 0, 0],
  [44, 26, 1, 44, 0, 0],
  [64, 18, 2, 32, 0, 0],
  [86, 24, 2, 43, 0, 0],
  [108, 16, 4, 27, 0, 0],
  [124, 18, 4, 31, 0, 0],
  [154, 22, 2, 38, 2, 39],
  [182, 22, 3, 36, 2, 37],
  [216, 26, 4, 43, 1, 44],
  [254, 30, 1, 50, 4, 51],
  [290, 22, 6, 36, 2, 37],
  [334, 22, 8, 37, 1, 38],
  [365, 24, 4, 40, 5, 41],
  [415, 24, 5, 41, 5, 42],
  [453, 28, 7, 45, 3, 46],
  [507, 28, 10, 46, 1, 47],
  [563, 26, 9, 43, 4, 44],
  [627, 26, 3, 44, 11, 45],
  [669, 26, 3, 41, 13, 42]
];

const ALIGNMENT = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54],
  [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70],
  [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86],
  [6, 34, 62, 90]
];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  EXP[i + 255] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const root = EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Array(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor) {
      for (let i = 0; i < ecLen; i += 1) rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

function utf8Bytes(text) {
  if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return out;
}

function pushBits(bits, value, length) {
  for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
}

function pickVersion(byteLength) {
  for (let v = 1; v < SPEC_M.length; v += 1) {
    const countBits = v < 10 ? 8 : 16;
    const capacityBits = SPEC_M[v][0] * 8;
    if (4 + countBits + byteLength * 8 <= capacityBits) return v;
  }
  return null;
}

function buildCodewords(bytes, version) {
  const [totalData, ecLen, g1Count, g1Len, g2Count, g2Len] = SPEC_M[version];
  const bits = [];
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(bits, b, 8);

  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  const pad = [0xec, 0x11];
  for (let i = 0; data.length < totalData; i += 1) data.push(pad[i & 1]);

  const blocks = [];
  const eccs = [];
  let offset = 0;
  for (let i = 0; i < g1Count + g2Count; i += 1) {
    const len = i < g1Count ? g1Len : g2Len;
    const block = data.slice(offset, offset + len);
    offset += len;
    blocks.push(block);
    eccs.push(rsRemainder(block, ecLen));
  }

  const interleaved = [];
  const maxDataLen = Math.max(g1Len, g2Len);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of blocks) if (i < block.length) interleaved.push(block[i]);
  }
  for (let i = 0; i < ecLen; i += 1) {
    for (const ecc of eccs) interleaved.push(ecc[i]);
  }
  return interleaved;
}

function makeGrid(size) {
  return Array.from({ length: size }, () => new Array(size).fill(null));
}

function cloneGrid(grid) {
  return grid.map((row) => row.slice());
}

function setFinder(grid, reserved, row0, col0) {
  const size = grid.length;
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = row0 + dr;
      const c = col0 + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const onEdge = dr === -1 || dr === 7 || dc === -1 || dc === 7;
      const dark = !onEdge && (
        dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
        (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
      );
      grid[r][c] = dark;
      reserved[r][c] = true;
    }
  }
}

function setAlignment(grid, reserved, r0, c0) {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const r = r0 + dr;
      const c = c0 + dc;
      grid[r][c] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      reserved[r][c] = true;
    }
  }
}

function bchEncode(value, poly, dataBits, totalBits) {
  let rem = value << (totalBits - dataBits);
  const polyBits = totalBits - dataBits + 1;
  for (let i = totalBits - 1; i >= polyBits - 1; i -= 1) {
    if ((rem >>> i) & 1) rem ^= poly << (i - polyBits + 1);
  }
  return (value << (totalBits - dataBits)) | rem;
}

function placeFormat(grid, reserved, mask) {
  const size = grid.length;
  // ECC Level M indicator = 00
  const bits = bchEncode((0b00 << 3) | mask, 0b10100110111, 5, 15) ^ 0b101010000010010;
  for (let i = 0; i < 15; i += 1) {
    const bit = Boolean((bits >>> i) & 1);
    if (i < 6) grid[i][8] = bit;
    else if (i < 8) grid[i + 1][8] = bit;
    else grid[size - 15 + i][8] = bit;

    if (i < 8) grid[8][size - 1 - i] = bit;
    else if (i < 9) grid[8][15 - i] = bit;
    else grid[8][14 - i] = bit;

    if (i < 6) reserved[i][8] = true;
    else if (i < 8) reserved[i + 1][8] = true;
    else reserved[size - 15 + i][8] = true;
    if (i < 8) reserved[8][size - 1 - i] = true;
    else if (i < 9) reserved[8][15 - i] = true;
    else reserved[8][14 - i] = true;
  }
}

function placeVersion(grid, reserved, version) {
  if (version < 7) return;
  const size = grid.length;
  const bits = bchEncode(version, 0b1111100100101, 6, 18);
  for (let i = 0; i < 18; i += 1) {
    const bit = Boolean((bits >>> i) & 1);
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    grid[a][b] = bit;
    grid[b][a] = bit;
    reserved[a][b] = true;
    reserved[b][a] = true;
  }
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

function penalty(grid) {
  const n = grid.length;
  let score = 0;

  // Rule 1: 5+ consecutive same-colour modules in row or column
  for (let r = 0; r < n; r += 1) {
    let runR = 1;
    let runC = 1;
    for (let i = 1; i < n; i += 1) {
      if (grid[r][i] === grid[r][i - 1]) runR += 1;
      else { if (runR >= 5) score += runR - 2; runR = 1; }
      if (grid[i][r] === grid[i - 1][r]) runC += 1;
      else { if (runC >= 5) score += runC - 2; runC = 1; }
    }
    if (runR >= 5) score += runR - 2;
    if (runC >= 5) score += runC - 2;
  }

  // Rule 2: 2x2 blocks of same colour
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }

  // Rule 3: 1:1:3:1:1 finder-like patterns
  const matchAt = (line, i) => {
    const a = line[i] && !line[i + 1] && line[i + 2] && line[i + 3] && line[i + 4] && !line[i + 5] && line[i + 6];
    if (!a) return false;
    const leftClear = i >= 4 && !line[i - 1] && !line[i - 2] && !line[i - 3] && !line[i - 4];
    const rightClear = i + 10 < n && !line[i + 7] && !line[i + 8] && !line[i + 9] && !line[i + 10];
    return leftClear || rightClear;
  };
  for (let i = 0; i < n; i += 1) {
    const row = grid[i];
    const col = grid.map((r) => r[i]);
    for (let j = 0; j <= n - 7; j += 1) {
      if (matchAt(row, j)) score += 40;
      if (matchAt(col, j)) score += 40;
    }
  }

  // Rule 4: dark module balance near 50%
  let dark = 0;
  for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (grid[r][c]) dark += 1;
  const pct = (dark * 100) / (n * n);
  const k = Math.min(Math.floor(Math.abs(pct - 50) / 5), Math.ceil(Math.abs(pct - 50) / 5));
  score += Math.floor(Math.abs(pct - 50) / 5) * 10 + (k < 0 ? 0 : 0);
  return score;
}

/**
 * Encode `text` into a QR code module matrix (`boolean[][]`, `true` = dark).
 * Returns null when `text` is empty or exceeds Version 20 Byte-M capacity.
 */
export function encodeQr(text) {
  if (!text || typeof text !== 'string') return null;
  const bytes = utf8Bytes(text);
  const version = pickVersion(bytes.length);
  if (!version) return null;

  const size = version * 4 + 17;
  const base = makeGrid(size);
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

  setFinder(base, reserved, 0, 0);
  setFinder(base, reserved, 0, size - 7);
  setFinder(base, reserved, size - 7, 0);

  const centers = ALIGNMENT[version];
  for (const r of centers) {
    for (const c of centers) {
      if (reserved[r][c]) continue;
      setAlignment(base, reserved, r, c);
    }
  }

  for (let i = 8; i < size - 8; i += 1) {
    const bit = i % 2 === 0;
    base[6][i] = bit;
    base[i][6] = bit;
    reserved[6][i] = true;
    reserved[i][6] = true;
  }

  base[4 * version + 9][8] = true;
  reserved[4 * version + 9][8] = true;

  placeFormat(base, reserved, 0);
  placeVersion(base, reserved, version);

  const codewords = buildCodewords(bytes, version);
  const dataBits = [];
  for (const cw of codewords) pushBits(dataBits, cw, 8);

  let bitIndex = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = col - dx;
        if (reserved[r][c]) continue;
        base[r][c] = bitIndex < dataBits.length ? Boolean(dataBits[bitIndex]) : false;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }

  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < MASKS.length; mask += 1) {
    const candidate = cloneGrid(base);
    const fn = MASKS[mask];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!reserved[r][c] && fn(r, c)) candidate[r][c] = !candidate[r][c];
      }
    }
    placeFormat(candidate, reserved, mask);
    const score = penalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

/** Build an SVG path (`M...h1v1h-1z`) and viewBox size (including quiet zone) for `text`. */
export function qrSvgData(text, margin = 4) {
  const matrix = encodeQr(text);
  if (!matrix) return null;
  const n = matrix.length;
  const parts = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r][c]) parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
    }
  }
  return { size: n + margin * 2, modules: n, path: parts.join('') };
}
