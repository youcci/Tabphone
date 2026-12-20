// SPDX-License-Identifier: AGPL-3.0-only
// Zero-dependency standard LZ4 block compressor/decompressor and fast 64-bit
// chunk hasher for Tabphone v7 parallel incremental OPFS checkpoints, with
// automatic portable WebAssembly SIMD128 acceleration (lz4.wasm) and pure JS fallback.

const HASH_LOG = 14;
const HASH_SIZE = 1 << HASH_LOG;
const HASH_SHIFT = 32 - HASH_LOG;
const MIN_MATCH = 4;
const MF_LIMIT = 12;
const LAST_LITERALS = 5;
const MAX_DISTANCE = 65535;

let wasmInst = null;
let wasmMemU8 = null;
let wasmMemU32 = null;

function refreshWasmViews() {
  if (!wasmInst) return;
  const buf = wasmInst.exports.memory.buffer;
  if (!wasmMemU8 || wasmMemU8.buffer !== buf) {
    wasmMemU8 = new Uint8Array(buf);
    wasmMemU32 = new Uint32Array(buf);
  }
}

export function initLz4Wasm(source) {
  if (!source) return false;
  try {
    const mod = source instanceof WebAssembly.Module
      ? source
      : new WebAssembly.Module(source instanceof Uint8Array ? source : new Uint8Array(source));
    const inst = new WebAssembly.Instance(mod, {});
    if (
      typeof inst.exports.reserve !== 'function' ||
      typeof inst.exports.lz4_compress !== 'function' ||
      typeof inst.exports.lz4_decompress !== 'function' ||
      typeof inst.exports.hash_chunk_64 !== 'function'
    ) return false;
    wasmInst = inst;
    wasmMemU8 = null;
    wasmMemU32 = null;
    refreshWasmViews();
    return true;
  } catch {
    wasmInst = null;
    return false;
  }
}

export function isLz4WasmActive() {
  return !!wasmInst;
}

export function resetLz4WasmForTests() {
  wasmInst = null;
  wasmMemU8 = null;
  wasmMemU32 = null;
}

/**
 * Fused fast path for a single 64 KiB checkpoint chunk: checks zero, computes
 * the exact 64-bit chunk hash, checks against baseHashes, and LZ4-compresses
 * only changed chunks. For incremental delta saves (hasBase=true), hashes
 * directly in place on SharedArrayBuffer without copying unchanged 64 KiB
 * chunks into Wasm linear memory.
 */
export function processCheckpointChunk(mem, off, len, baseH1, baseH2, hasBase, hashTable, scratchComp, maxOut) {
  if (isZeroChunk(mem, off, len)) {
    return { zero: true, changed: false, h1: 0, h2: 0, compressed: null };
  }
  if (hasBase) {
    // Delta fast path: hash directly from SAB without copying unchanged 64 KiB chunks into Wasm.
    const [h1, h2] = hashChunk64(mem, off, len);
    if (baseH1 === h1 && baseH2 === h2) {
      return { zero: false, changed: false, h1, h2, compressed: null };
    }
    const comp = lz4Compress(mem.subarray(off, off + len), hashTable, scratchComp, maxOut);
    return { zero: false, changed: true, h1, h2, compressed: comp ? comp.slice() : null };
  }
  if (wasmInst) {
    const dstCap = (maxOut > 0 ? maxOut : lz4CompressBound(len)) + 32;
    const srcAligned = (len + 15) & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + dstCap) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(mem.subarray(off, off + len), ptr);
      const hPtr = wasmInst.exports.hash_chunk_64(ptr, len) >>> 0;
      const h1 = wasmMemU32[hPtr >>> 2];
      const h2 = wasmMemU32[(hPtr >>> 2) + 1];
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_compress(ptr, len, dstPtr, dstCap, maxOut > 0 ? maxOut : 0);
      if (n >= 0) {
        return { zero: false, changed: true, h1, h2, compressed: wasmMemU8.slice(dstPtr, dstPtr + n) };
      }
      return { zero: false, changed: true, h1, h2, compressed: null };
    }
  }
  const [h1, h2] = hashChunk64(mem, off, len);
  const comp = lz4Compress(mem.subarray(off, off + len), hashTable, scratchComp, maxOut);
  return { zero: false, changed: true, h1, h2, compressed: comp ? comp.slice() : null };
}

export function isZeroChunk(mem, off, len = 65536) {
  const words = new Int32Array(mem.buffer, mem.byteOffset + off, len >>> 2);
  let i = 0;
  for (; i + 8 <= words.length; i += 8) {
    if (
      words[i] | words[i + 1] | words[i + 2] | words[i + 3] |
      words[i + 4] | words[i + 5] | words[i + 6] | words[i + 7]
    ) return false;
  }
  for (; i < words.length; i++) if (words[i]) return false;
  return true;
}

export function hashChunk64(mem, off, len = 65536) {
  const words = new Uint32Array(mem.buffer, mem.byteOffset + off, len >>> 2);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    h1 = Math.imul(h1 ^ w, 0x01000193);
    h2 = Math.imul(h2 ^ (w >>> 11) ^ w, 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 16;
  // Reserve [0, 0] strictly for all-zero chunks so non-zero hashes never collide with zero sentinel.
  if ((h1 | h2) === 0) h1 = 1;
  return [h1 >>> 0, h2 >>> 0];
}

export function lz4CompressBound(len) {
  return len + Math.floor(len / 255) + 16;
}

/**
 * Standard LZ4 block compression.
 * Returns a Uint8Array slice of compressed bytes, or null if incompressible
 * (when maxOut is specified and output would exceed maxOut).
 */
export function lz4Compress(src, hashTable = null, outBuf = null, maxOut = 0) {
  const srcLen = src.byteLength;
  if (srcLen === 0) return new Uint8Array(0);
  const limit = maxOut > 0 ? maxOut : lz4CompressBound(srcLen);
  if (wasmInst && srcLen <= 16 * 1024 * 1024) {
    const dstCap = limit + 32;
    const srcAligned = (srcLen + 15) & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + dstCap) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(src, ptr);
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_compress(ptr, srcLen, dstPtr, dstCap, maxOut > 0 ? maxOut : 0);
      if (n < 0) return null;
      if (outBuf && outBuf.byteLength >= n) {
        outBuf.set(wasmMemU8.subarray(dstPtr, dstPtr + n), 0);
        return outBuf.subarray(0, n);
      }
      return wasmMemU8.slice(dstPtr, dstPtr + n);
    }
  }
  const dst = outBuf && outBuf.byteLength >= limit + 32 ? outBuf : new Uint8Array(limit + 32);
  const table = hashTable && hashTable.length === HASH_SIZE ? hashTable : new Int32Array(HASH_SIZE);
  table.fill(-1);

  let s = 0;
  let anchor = 0;
  let d = 0;
  const mflimit = srcLen - MF_LIMIT;
  const matchLimit = srcLen - LAST_LITERALS;

  if (srcLen >= MF_LIMIT + 1) {
    while (s <= mflimit) {
      let matchPos = -1;
      let step = 1;
      let searchMatchNb = 1 << 6;

      while (s <= mflimit) {
        const v = (src[s] | (src[s + 1] << 8) | (src[s + 2] << 16) | (src[s + 3] << 24));
        const h = (Math.imul(v, 2654435761) >>> HASH_SHIFT);
        const ref = table[h];
        table[h] = s;
        if (
          ref >= 0 &&
          s - ref <= MAX_DISTANCE &&
          src[ref] === src[s] &&
          src[ref + 1] === src[s + 1] &&
          src[ref + 2] === src[s + 2] &&
          src[ref + 3] === src[s + 3]
        ) {
          matchPos = ref;
          break;
        }
        s += step;
        step = searchMatchNb++ >>> 6;
      }

      if (matchPos < 0) break;

      // Expand match backward while matching and after anchor.
      while (s > anchor && matchPos > 0 && src[s - 1] === src[matchPos - 1]) {
        s--;
        matchPos--;
      }

      const litLen = s - anchor;
      const dist = s - matchPos;

      // Measure match length beyond MIN_MATCH.
      let m = s + MIN_MATCH;
      let r = matchPos + MIN_MATCH;
      while (m < matchLimit && src[m] === src[r]) {
        m++;
        r++;
      }
      const matchLen = m - s - MIN_MATCH;

      // Check output limit before writing.
      const needed = 1 + (litLen >= 15 ? Math.floor((litLen - 15) / 255) + 1 : 0) +
        litLen + 2 + (matchLen >= 15 ? Math.floor((matchLen - 15) / 255) + 1 : 0);
      if (d + needed > limit) return null;

      // Write token.
      const litTok = litLen < 15 ? litLen : 15;
      const matchTok = matchLen < 15 ? matchLen : 15;
      dst[d++] = (litTok << 4) | matchTok;

      // Write extra literal length bytes.
      if (litLen >= 15) {
        let rem = litLen - 15;
        while (rem >= 255) { dst[d++] = 255; rem -= 255; }
        dst[d++] = rem;
      }

      // Copy literals.
      if (litLen > 0) {
        dst.set(src.subarray(anchor, s), d);
        d += litLen;
      }

      // Write little-endian offset.
      dst[d++] = dist & 0xff;
      dst[d++] = (dist >>> 8) & 0xff;

      // Write extra match length bytes.
      if (matchLen >= 15) {
        let rem = matchLen - 15;
        while (rem >= 255) { dst[d++] = 255; rem -= 255; }
        dst[d++] = rem;
      }

      s = m;
      anchor = s;
      if (s <= mflimit) {
        const p = s - 2;
        const v2 = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24));
        table[Math.imul(v2, 2654435761) >>> HASH_SHIFT] = p;
      }
    }
  }

  // Write final literals.
  const lastLit = srcLen - anchor;
  const lastNeeded = 1 + (lastLit >= 15 ? Math.floor((lastLit - 15) / 255) + 1 : 0) + lastLit;
  if (d + lastNeeded > limit) return null;

  if (lastLit >= 15) {
    dst[d++] = 0xf0;
    let rem = lastLit - 15;
    while (rem >= 255) { dst[d++] = 255; rem -= 255; }
    dst[d++] = rem;
  } else {
    dst[d++] = lastLit << 4;
  }
  if (lastLit > 0) {
    dst.set(src.subarray(anchor, srcLen), d);
    d += lastLit;
  }

  return outBuf ? dst.subarray(0, d) : dst.slice(0, d);
}

/**
 * Standard LZ4 block decompression into outBuf (or a new Uint8Array of rawLen).
 * Throws on malformed or truncated streams.
 */
export function lz4Decompress(src, rawLen, outBuf = null) {
  const dst = outBuf ?? new Uint8Array(rawLen);
  if (dst.byteLength < rawLen) throw Error('LZ4 destination too small');
  if (rawLen === 0) {
    if (src.byteLength !== 0) throw Error('LZ4 trailing bytes');
    return dst.subarray(0, 0);
  }
  if (wasmInst && rawLen <= 16 * 1024 * 1024 && src.byteLength <= 17 * 1024 * 1024) {
    const srcAligned = (src.byteLength + 15) & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + rawLen) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(src, ptr);
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_decompress(ptr, src.byteLength, dstPtr, rawLen);
      if (n < 0) throw Error('LZ4 decode error ' + n);
      dst.set(wasmMemU8.subarray(dstPtr, dstPtr + rawLen), 0);
      return dst.subarray(0, rawLen);
    }
  }
  const srcLen = src.byteLength;
  let s = 0;
  let d = 0;

  while (s < srcLen) {
    const token = src[s++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        if (s >= srcLen) throw Error('LZ4 truncated literal length');
        b = src[s++];
        litLen += b;
      } while (b === 255);
    }
    if (s + litLen > srcLen || d + litLen > rawLen) {
      throw Error('LZ4 literal bounds exceeded');
    }
    if (litLen > 0) {
      dst.set(src.subarray(s, s + litLen), d);
      s += litLen;
      d += litLen;
    }
    if (s >= srcLen) break;

    if (s + 2 > srcLen) throw Error('LZ4 truncated match offset');
    const dist = src[s] | (src[s + 1] << 8);
    s += 2;
    if (dist === 0 || dist > d) throw Error('LZ4 invalid match offset');

    let matchLen = (token & 0x0f) + MIN_MATCH;
    if ((token & 0x0f) === 15) {
      let b;
      do {
        if (s >= srcLen) throw Error('LZ4 truncated match length');
        b = src[s++];
        matchLen += b;
      } while (b === 255);
    }
    if (d + matchLen > rawLen) throw Error('LZ4 match bounds exceeded');

    let ref = d - dist;
    if (dist >= matchLen) {
      dst.copyWithin(d, ref, ref + matchLen);
      d += matchLen;
    } else {
      // Overlapping RLE copy: byte-by-byte preserves exact LZ4 overlap semantics.
      for (let i = 0; i < matchLen; i++) {
        dst[d++] = dst[ref++];
      }
    }
  }

  if (d !== rawLen) throw Error('LZ4 decoded length mismatch');
  return dst.subarray(0, rawLen);
}
