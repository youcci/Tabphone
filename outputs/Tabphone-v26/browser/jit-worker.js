// lz4.mjs
var HASH_LOG = 14;
var HASH_SIZE = 1 << HASH_LOG;
var HASH_SHIFT = 32 - HASH_LOG;
var MIN_MATCH = 4;
var MF_LIMIT = 12;
var LAST_LITERALS = 5;
var MAX_DISTANCE = 65535;
var wasmInst = null;
var wasmMemU8 = null;
var wasmMemU32 = null;
function refreshWasmViews() {
  if (!wasmInst) return;
  const buf = wasmInst.exports.memory.buffer;
  if (!wasmMemU8 || wasmMemU8.buffer !== buf) {
    wasmMemU8 = new Uint8Array(buf);
    wasmMemU32 = new Uint32Array(buf);
  }
}
function initLz4Wasm(source) {
  if (!source) return false;
  try {
    const mod = source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source instanceof Uint8Array ? source : new Uint8Array(source));
    const inst = new WebAssembly.Instance(mod, {});
    if (typeof inst.exports.reserve !== "function" || typeof inst.exports.lz4_compress !== "function" || typeof inst.exports.lz4_decompress !== "function" || typeof inst.exports.hash_chunk_64 !== "function") return false;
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
function lz4CompressBound(len) {
  return len + Math.floor(len / 255) + 16;
}
function lz4Compress(src, hashTable = null, outBuf = null, maxOut = 0) {
  const srcLen = src.byteLength;
  if (srcLen === 0) return new Uint8Array(0);
  const limit2 = maxOut > 0 ? maxOut : lz4CompressBound(srcLen);
  if (wasmInst && srcLen <= 16 * 1024 * 1024) {
    const dstCap = limit2 + 32;
    const srcAligned = srcLen + 15 & ~15;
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
  const dst = outBuf && outBuf.byteLength >= limit2 + 32 ? outBuf : new Uint8Array(limit2 + 32);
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
        const v = src[s] | src[s + 1] << 8 | src[s + 2] << 16 | src[s + 3] << 24;
        const h = Math.imul(v, 2654435761) >>> HASH_SHIFT;
        const ref = table[h];
        table[h] = s;
        if (ref >= 0 && s - ref <= MAX_DISTANCE && src[ref] === src[s] && src[ref + 1] === src[s + 1] && src[ref + 2] === src[s + 2] && src[ref + 3] === src[s + 3]) {
          matchPos = ref;
          break;
        }
        s += step;
        step = searchMatchNb++ >>> 6;
      }
      if (matchPos < 0) break;
      while (s > anchor && matchPos > 0 && src[s - 1] === src[matchPos - 1]) {
        s--;
        matchPos--;
      }
      const litLen = s - anchor;
      const dist = s - matchPos;
      let m = s + MIN_MATCH;
      let r = matchPos + MIN_MATCH;
      while (m < matchLimit && src[m] === src[r]) {
        m++;
        r++;
      }
      const matchLen = m - s - MIN_MATCH;
      const needed = 1 + (litLen >= 15 ? Math.floor((litLen - 15) / 255) + 1 : 0) + litLen + 2 + (matchLen >= 15 ? Math.floor((matchLen - 15) / 255) + 1 : 0);
      if (d + needed > limit2) return null;
      const litTok = litLen < 15 ? litLen : 15;
      const matchTok = matchLen < 15 ? matchLen : 15;
      dst[d++] = litTok << 4 | matchTok;
      if (litLen >= 15) {
        let rem = litLen - 15;
        while (rem >= 255) {
          dst[d++] = 255;
          rem -= 255;
        }
        dst[d++] = rem;
      }
      if (litLen > 0) {
        dst.set(src.subarray(anchor, s), d);
        d += litLen;
      }
      dst[d++] = dist & 255;
      dst[d++] = dist >>> 8 & 255;
      if (matchLen >= 15) {
        let rem = matchLen - 15;
        while (rem >= 255) {
          dst[d++] = 255;
          rem -= 255;
        }
        dst[d++] = rem;
      }
      s = m;
      anchor = s;
      if (s <= mflimit) {
        const p = s - 2;
        const v2 = src[p] | src[p + 1] << 8 | src[p + 2] << 16 | src[p + 3] << 24;
        table[Math.imul(v2, 2654435761) >>> HASH_SHIFT] = p;
      }
    }
  }
  const lastLit = srcLen - anchor;
  const lastNeeded = 1 + (lastLit >= 15 ? Math.floor((lastLit - 15) / 255) + 1 : 0) + lastLit;
  if (d + lastNeeded > limit2) return null;
  if (lastLit >= 15) {
    dst[d++] = 240;
    let rem = lastLit - 15;
    while (rem >= 255) {
      dst[d++] = 255;
      rem -= 255;
    }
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
function lz4Decompress(src, rawLen, outBuf = null) {
  const dst = outBuf ?? new Uint8Array(rawLen);
  if (dst.byteLength < rawLen) throw Error("LZ4 destination too small");
  if (rawLen === 0) {
    if (src.byteLength !== 0) throw Error("LZ4 trailing bytes");
    return dst.subarray(0, 0);
  }
  if (wasmInst && rawLen <= 16 * 1024 * 1024 && src.byteLength <= 17 * 1024 * 1024) {
    const srcAligned = src.byteLength + 15 & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + rawLen) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(src, ptr);
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_decompress(ptr, src.byteLength, dstPtr, rawLen);
      if (n < 0) throw Error("LZ4 decode error " + n);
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
        if (s >= srcLen) throw Error("LZ4 truncated literal length");
        b = src[s++];
        litLen += b;
      } while (b === 255);
    }
    if (s + litLen > srcLen || d + litLen > rawLen) {
      throw Error("LZ4 literal bounds exceeded");
    }
    if (litLen > 0) {
      dst.set(src.subarray(s, s + litLen), d);
      s += litLen;
      d += litLen;
    }
    if (s >= srcLen) break;
    if (s + 2 > srcLen) throw Error("LZ4 truncated match offset");
    const dist = src[s] | src[s + 1] << 8;
    s += 2;
    if (dist === 0 || dist > d) throw Error("LZ4 invalid match offset");
    let matchLen = (token & 15) + MIN_MATCH;
    if ((token & 15) === 15) {
      let b;
      do {
        if (s >= srcLen) throw Error("LZ4 truncated match length");
        b = src[s++];
        matchLen += b;
      } while (b === 255);
    }
    if (d + matchLen > rawLen) throw Error("LZ4 match bounds exceeded");
    let ref = d - dist;
    if (dist >= matchLen) {
      dst.copyWithin(d, ref, ref + matchLen);
      d += matchLen;
    } else {
      for (let i = 0; i < matchLen; i++) {
        dst[d++] = dst[ref++];
      }
    }
  }
  if (d !== rawLen) throw Error("LZ4 decoded length mismatch");
  return dst.subarray(0, rawLen);
}

// wasm-supermerge.mjs
var WASM_MAGIC = [0, 97, 115, 109, 1, 0, 0, 0];
var UNIFIED_TYPE_SECTION = new Uint8Array([
  1,
  16,
  2,
  96,
  4,
  126,
  126,
  126,
  126,
  1,
  126,
  96,
  3,
  126,
  126,
  126,
  1,
  126
]);
var CANONICAL_GLOBAL_ENTRY = new Uint8Array([127, 1, 65, 0, 11]);
function readUleb(buf, pos, end) {
  let val = 0;
  let shift = 0;
  while (pos < end) {
    const b = buf[pos++];
    val += (b & 127) * 2 ** shift;
    if ((b & 128) === 0) return { val, pos };
    shift += 7;
    if (shift > 35) return null;
  }
  return null;
}
function skipSleb(buf, pos, end, maxBits = 64) {
  let shift = 0;
  while (pos < end) {
    const b = buf[pos++];
    if ((b & 128) === 0) return pos;
    shift += 7;
    if (shift > maxBits + 7) return -1;
  }
  return -1;
}
function skipUleb(buf, pos, end, maxBits = 64) {
  let shift = 0;
  while (pos < end) {
    const b = buf[pos++];
    if ((b & 128) === 0) return pos;
    shift += 7;
    if (shift > maxBits + 7) return -1;
  }
  return -1;
}
function writeUleb(out, val) {
  let v = val >>> 0;
  do {
    let b = v & 127;
    v >>>= 7;
    if (v !== 0) b |= 128;
    out.push(b);
  } while (v !== 0);
}
function ulebSize(val) {
  let v = val >>> 0;
  let n = 1;
  while (v >= 128) {
    v >>>= 7;
    n++;
  }
  return n;
}
function bytesEqual(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}
function skipMemArg(buf, pos, end) {
  const align = readUleb(buf, pos, end);
  if (!align) return -1;
  pos = align.pos;
  if (align.val & 64) {
    pos = skipUleb(buf, pos, end, 32);
    if (pos < 0) return -1;
  }
  return skipUleb(buf, pos, end, 64);
}
function skipBlockType(buf, pos, end) {
  if (pos >= end) return -1;
  const b = buf[pos];
  if (b === 64 || b >= 111 && b <= 127) return pos + 1;
  return skipSleb(buf, pos, end, 33);
}
function parseJitModule(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 24) return null;
  for (let i = 0; i < 8; i++) if (bytes[i] !== WASM_MAGIC[i]) return null;
  let pos = 8;
  const end = bytes.byteLength;
  let typeSec = null;
  let importSec = null;
  let funcTypes = null;
  let hasGlobal = false;
  let codeBodies = null;
  while (pos < end) {
    const secId = bytes[pos++];
    const sz = readUleb(bytes, pos, end);
    if (!sz) return null;
    const secStart = sz.pos;
    const secEnd = secStart + sz.val;
    if (secEnd > end) return null;
    if (secId === 1) {
      const cnt = readUleb(bytes, secStart, secEnd);
      if (!cnt || cnt.val !== 1 && cnt.val !== 2) return null;
      const p = cnt.pos;
      const t0 = UNIFIED_TYPE_SECTION.subarray(3, 11);
      if (secEnd - p < t0.length || !bytesEqual(bytes.subarray(p, p + t0.length), t0)) return null;
      if (cnt.val === 2) {
        const t1 = UNIFIED_TYPE_SECTION.subarray(11, 18);
        if (secEnd - (p + t0.length) !== t1.length || !bytesEqual(bytes.subarray(p + t0.length, secEnd), t1)) return null;
      } else if (p + t0.length !== secEnd) {
        return null;
      }
      typeSec = bytes.subarray(secStart, secEnd);
    } else if (secId === 2) {
      const cnt = readUleb(bytes, secStart, secEnd);
      if (!cnt || cnt.val < 1 || cnt.val > 4) return null;
      let p = cnt.pos;
      for (let i = 0; i < cnt.val; i++) {
        const mLen = readUleb(bytes, p, secEnd);
        if (!mLen || mLen.pos + mLen.val > secEnd) return null;
        p = mLen.pos + mLen.val;
        const nLen = readUleb(bytes, p, secEnd);
        if (!nLen || nLen.pos + nLen.val >= secEnd) return null;
        p = nLen.pos + nLen.val;
        const kind = bytes[p++];
        if (kind === 0 || kind === 3) return null;
        if (kind === 1) {
          if (p + 2 > secEnd) return null;
          p++;
          const flags = bytes[p++];
          p = skipUleb(bytes, p, secEnd, 64);
          if (p < 0) return null;
          if (flags & 1) {
            p = skipUleb(bytes, p, secEnd, 64);
            if (p < 0) return null;
          }
        } else if (kind === 2) {
          if (p + 1 > secEnd) return null;
          const flags = bytes[p++];
          p = skipUleb(bytes, p, secEnd, 64);
          if (p < 0) return null;
          if (flags & 1) {
            p = skipUleb(bytes, p, secEnd, 64);
            if (p < 0) return null;
          }
        } else {
          return null;
        }
      }
      if (p !== secEnd) return null;
      importSec = bytes.subarray(secStart, secEnd);
    } else if (secId === 3) {
      const cnt = readUleb(bytes, secStart, secEnd);
      if (!cnt || cnt.val < 1) return null;
      let p = cnt.pos;
      funcTypes = new Uint8Array(cnt.val);
      for (let i = 0; i < cnt.val; i++) {
        const ti = readUleb(bytes, p, secEnd);
        if (!ti || ti.val > 1) return null;
        funcTypes[i] = ti.val;
        p = ti.pos;
      }
      if (p !== secEnd) return null;
    } else if (secId === 6) {
      const cnt = readUleb(bytes, secStart, secEnd);
      if (!cnt || cnt.val !== 1) return null;
      if (!bytesEqual(bytes.subarray(cnt.pos, secEnd), CANONICAL_GLOBAL_ENTRY)) return null;
      hasGlobal = true;
    } else if (secId === 7) {
      if (secEnd - secStart !== 5 || bytes[secStart] !== 1 || bytes[secStart + 1] !== 1 || bytes[secStart + 2] !== 102 || bytes[secStart + 3] !== 0 || bytes[secStart + 4] !== 0) {
        return null;
      }
    } else if (secId === 10) {
      const cnt = readUleb(bytes, secStart, secEnd);
      if (!cnt || !funcTypes || cnt.val !== funcTypes.length) return null;
      let p = cnt.pos;
      codeBodies = new Array(cnt.val);
      for (let i = 0; i < cnt.val; i++) {
        const bsz = readUleb(bytes, p, secEnd);
        if (!bsz || bsz.pos + bsz.val > secEnd) return null;
        codeBodies[i] = bytes.subarray(bsz.pos, bsz.pos + bsz.val);
        p = bsz.pos + bsz.val;
      }
      if (p !== secEnd) return null;
    } else {
      return null;
    }
    pos = secEnd;
  }
  if (!typeSec || !importSec || !funcTypes || !codeBodies || funcTypes[0] !== 0) return null;
  return { importSec, funcTypes, hasGlobal, codeBodies };
}
function skipLocals(body) {
  const end = body.byteLength;
  const groups = readUleb(body, 0, end);
  if (!groups) return -1;
  let pos = groups.pos;
  for (let i = 0; i < groups.val; i++) {
    pos = skipUleb(body, pos, end, 32);
    if (pos < 0 || pos >= end) return -1;
    pos++;
  }
  return pos;
}
function zeroCpuGuard(body) {
  const start = skipLocals(body);
  if (start < 0) return null;
  let pos = start;
  const take = (...want) => want.every((b) => body[pos++] === b);
  if (!take(32, 1, 80, 4, 64)) return null;
  const calls = [];
  while (body[pos + 2] === 66) {
    if (!take(66, 0, 66, 0, 66, 0, 66, 0, 16)) return null;
    const callee = readUleb(body, pos, body.byteLength);
    if (!callee) return null;
    calls.push(callee.val);
    pos = callee.pos;
    if (!take(26)) return null;
  }
  return take(66, 0, 15, 11) ? { start, end: pos, calls } : null;
}
function relocateBody(body, funcDelta, globalDelta, guard = null) {
  if (funcDelta === 0 && globalDelta === 0 && !guard) return body;
  const end = body.byteLength;
  let pos = skipLocals(body);
  if (pos < 0) return null;
  const patches = [];
  const relocate = (start, stop, index) => {
    const bytes = [];
    writeUleb(bytes, index);
    patches.push({ start, end: stop, bytes });
  };
  let depth = 0;
  if (guard) {
    patches.push({ start: guard.start, end: guard.end, bytes: [2, 64, 32, 1, 80, 13, 0] });
    pos = guard.end;
  }
  while (pos < end) {
    const op = body[pos++];
    switch (op) {
      // 0-immediate control/parametric/drop/select/numeric/sign-ext
      case 0:
      case 1:
      case 5:
      case 15:
      case 26:
      case 27:
        break;
      case 11:
        depth--;
        break;
      // Block / loop / if: blocktype
      case 2:
      case 3:
      case 4:
        depth++;
        pos = skipBlockType(body, pos, end);
        if (pos < 0) return null;
        break;
      // br / br_if: uleb label; br_table: vec(uleb) + default uleb
      case 12:
      case 13:
      case 14: {
        let labels = 1;
        if (op === 14) {
          const cnt = readUleb(body, pos, end);
          if (!cnt) return null;
          labels = cnt.val + 1;
          pos = cnt.pos;
        }
        for (let i = 0; i < labels; i++) {
          const label = readUleb(body, pos, end);
          if (!label) return null;
          if (guard && label.val === depth) return relocateBody(body, funcDelta, globalDelta);
          pos = label.pos;
        }
        break;
      }
      // call / return_call: RELOCATE funcidx!
      case 16:
      case 18: {
        const start = pos;
        const idx = readUleb(body, pos, end);
        if (!idx) return null;
        pos = idx.pos;
        if (funcDelta !== 0) relocate(start, pos, idx.val + funcDelta);
        break;
      }
      // call_indirect / return_call_indirect: typeidx uleb + tableidx uleb (unchanged!)
      case 17:
      case 19:
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      // select t*: vec(valtype)
      case 28: {
        const cnt = readUleb(body, pos, end);
        if (!cnt) return null;
        pos = cnt.pos + cnt.val;
        if (pos > end) return null;
        break;
      }
      // local.get / local.set / local.tee: localidx uleb
      case 32:
      case 33:
      case 34:
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      // global.get / global.set: RELOCATE globalidx!
      case 35:
      case 36: {
        const start = pos;
        const idx = readUleb(body, pos, end);
        if (!idx) return null;
        pos = idx.pos;
        if (globalDelta !== 0) relocate(start, pos, idx.val + globalDelta);
        break;
      }
      // memory loads & stores (0x28 .. 0x3e): memarg
      case 40:
      case 41:
      case 42:
      case 43:
      case 44:
      case 45:
      case 46:
      case 47:
      case 48:
      case 49:
      case 50:
      case 51:
      case 52:
      case 53:
      case 54:
      case 55:
      case 56:
      case 57:
      case 58:
      case 59:
      case 60:
      case 61:
      case 62:
        pos = skipMemArg(body, pos, end);
        if (pos < 0) return null;
        break;
      // memory.size / memory.grow: memidx uleb
      case 63:
      case 64:
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      // Constants
      case 65:
        pos = skipSleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      case 66:
        pos = skipSleb(body, pos, end, 64);
        if (pos < 0) return null;
        break;
      case 67:
        pos += 4;
        if (pos > end) return null;
        break;
      case 68:
        pos += 8;
        if (pos > end) return null;
        break;
      // Prefix 0xfc (trunc_sat, bulk memory, wide arithmetic)
      case 252: {
        const sub = readUleb(body, pos, end);
        if (!sub) return null;
        pos = sub.pos;
        if (sub.val <= 7) {
        } else if (sub.val === 8) {
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val === 9) {
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val === 10) {
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val === 11) {
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val >= 19 && sub.val <= 22) {
        } else {
          return null;
        }
        break;
      }
      // Prefix 0xfd (SIMD128 + Relaxed SIMD)
      case 253: {
        const sub = readUleb(body, pos, end);
        if (!sub) return null;
        pos = sub.pos;
        const s = sub.val;
        if (s <= 11 || s === 92 || s === 93) {
          pos = skipMemArg(body, pos, end);
          if (pos < 0) return null;
        } else if (s === 12 || s === 13) {
          pos += 16;
          if (pos > end) return null;
        } else if (s >= 21 && s <= 34) {
          pos += 1;
          if (pos > end) return null;
        } else if (s >= 84 && s <= 91) {
          pos = skipMemArg(body, pos, end);
          if (pos < 0 || pos >= end) return null;
          pos += 1;
        } else if (s <= 275) {
        } else {
          return null;
        }
        break;
      }
      // Prefix 0xfe (Atomics / Threads)
      case 254: {
        const sub = readUleb(body, pos, end);
        if (!sub) return null;
        pos = sub.pos;
        if (sub.val === 3) {
          if (pos >= end || body[pos] !== 0) return null;
          pos += 1;
        } else if (sub.val <= 78) {
          pos = skipMemArg(body, pos, end);
          if (pos < 0) return null;
        } else {
          return null;
        }
        break;
      }
      default:
        if (op >= 69 && op <= 196) break;
        return null;
    }
  }
  if (guard) {
    const tail = [15, 11];
    for (const callee of guard.calls) {
      tail.push(66, 0, 66, 0, 66, 0, 66, 0, 16);
      writeUleb(tail, callee + funcDelta);
      tail.push(26);
    }
    tail.push(66, 0, 11);
    patches.push({ start: end - 1, end, bytes: tail });
  }
  if (!patches.length) return body;
  let totalLen = end;
  for (const p of patches) totalLen += p.bytes.length - (p.end - p.start);
  const out = new Uint8Array(totalLen);
  let src = 0;
  let dst = 0;
  for (const p of patches) {
    if (p.start > src) {
      out.set(body.subarray(src, p.start), dst);
      dst += p.start - src;
    }
    out.set(p.bytes, dst);
    dst += p.bytes.length;
    src = p.end;
  }
  if (src < end) out.set(body.subarray(src, end), dst);
  return out;
}
function mergeWasmModules(rawList, tailGuard = false) {
  const steps = mergeSteps(rawList, tailGuard);
  let step;
  do
    step = steps.next();
  while (!step.done);
  return step.value;
}
function* mergeSteps(rawList, tailGuard = false) {
  if (!Array.isArray(rawList) || rawList.length < (tailGuard ? 1 : 2)) return null;
  const least = Math.min(2, rawList.length);
  let refImport = null;
  const parsed = [];
  const skipped = [];
  for (let i = 0; i < rawList.length; i++) {
    const p = parseJitModule(rawList[i]);
    if (!p) {
      skipped.push(i);
      continue;
    }
    if (!refImport) {
      refImport = p.importSec;
    } else if (!bytesEqual(refImport, p.importSec)) {
      skipped.push(i);
      continue;
    }
    parsed.push({ index: i, p });
  }
  if (parsed.length < least) return null;
  const funcTypesOut = [];
  const exportEntries = [];
  const bodiesOut = [];
  const merged = [];
  let totalGlobals = 0;
  for (const { index, p } of parsed) {
    const funcBase = funcTypesOut.length;
    const globalBase = totalGlobals;
    const guards = tailGuard ? p.codeBodies.map(zeroCpuGuard) : [];
    const zeroSafe = !!guards[0] && guards[0].calls.every((k) => k > 0 && p.funcTypes[k] === 0 && guards[k]?.calls.length === 0);
    const needsReloc = zeroSafe || funcBase > 0 || p.hasGlobal && globalBase > 0;
    let relocBodies;
    if (!needsReloc) {
      relocBodies = p.codeBodies;
    } else {
      relocBodies = new Array(p.codeBodies.length);
      let ok = true;
      for (let b = 0; b < p.codeBodies.length; b++) {
        const rb = relocateBody(p.codeBodies[b], funcBase, p.hasGlobal ? globalBase : 0, zeroSafe ? guards[b] : null);
        if (!rb) {
          ok = false;
          break;
        }
        relocBodies[b] = rb;
      }
      if (!ok) {
        skipped.push(index);
        continue;
      }
    }
    const exportName = rawList.length === 1 ? "f" : "f" + merged.length;
    exportEntries.push({ name: exportName, funcIdx: funcBase });
    merged.push(tailGuard ? { index, exportName, zeroSafe } : { index, exportName });
    for (let f = 0; f < p.funcTypes.length; f++) funcTypesOut.push(p.funcTypes[f]);
    for (let b = 0; b < relocBodies.length; b++) bodiesOut.push(relocBodies[b]);
    if (p.hasGlobal) totalGlobals++;
    yield;
  }
  if (merged.length < least) return null;
  const importHdr = [2];
  writeUleb(importHdr, refImport.byteLength);
  const funcPayload = [];
  writeUleb(funcPayload, funcTypesOut.length);
  for (let i = 0; i < funcTypesOut.length; i++) funcPayload.push(funcTypesOut[i]);
  const funcHdr = [3];
  writeUleb(funcHdr, funcPayload.length);
  let globalHdr = null;
  let globalCountBytes = null;
  if (totalGlobals > 0) {
    globalCountBytes = [];
    writeUleb(globalCountBytes, totalGlobals);
    const globPayloadLen = globalCountBytes.length + totalGlobals * CANONICAL_GLOBAL_ENTRY.byteLength;
    globalHdr = [6];
    writeUleb(globalHdr, globPayloadLen);
  }
  const exportPayload = [];
  writeUleb(exportPayload, exportEntries.length);
  for (const ex of exportEntries) {
    writeUleb(exportPayload, ex.name.length);
    for (let c = 0; c < ex.name.length; c++) exportPayload.push(ex.name.charCodeAt(c));
    exportPayload.push(0);
    writeUleb(exportPayload, ex.funcIdx);
  }
  const exportHdr = [7];
  writeUleb(exportHdr, exportPayload.length);
  const codeCountBytes = [];
  writeUleb(codeCountBytes, bodiesOut.length);
  let codePayloadLen = codeCountBytes.length;
  for (let i = 0; i < bodiesOut.length; i++) {
    const blen = bodiesOut[i].byteLength;
    codePayloadLen += ulebSize(blen) + blen;
  }
  const codeHdr = [10];
  writeUleb(codeHdr, codePayloadLen);
  const totalSize = 8 + UNIFIED_TYPE_SECTION.byteLength + importHdr.length + refImport.byteLength + funcHdr.length + funcPayload.length + (globalHdr ? globalHdr.length + globalCountBytes.length + totalGlobals * CANONICAL_GLOBAL_ENTRY.byteLength : 0) + exportHdr.length + exportPayload.length + codeHdr.length + codePayloadLen;
  const out = new Uint8Array(totalSize);
  let at = 0;
  const put = (arr) => {
    out.set(arr, at);
    at += arr.length;
  };
  put(WASM_MAGIC);
  put(UNIFIED_TYPE_SECTION);
  put(importHdr);
  put(refImport);
  put(funcHdr);
  put(funcPayload);
  if (globalHdr) {
    put(globalHdr);
    put(globalCountBytes);
    for (let i = 0; i < totalGlobals; i++) put(CANONICAL_GLOBAL_ENTRY);
  }
  put(exportHdr);
  put(exportPayload);
  put(codeHdr);
  put(codeCountBytes);
  const tmp = [];
  for (let i = 0; i < bodiesOut.length; i++) {
    const body = bodiesOut[i];
    tmp.length = 0;
    writeUleb(tmp, body.byteLength);
    put(tmp);
    put(body);
  }
  return { bytes: out, merged, skipped };
}

// jit-emitter.mjs
var host = { unkernel: { kw_host_jit_caps: () => 0, kw_host_jit_compile: () => -1, kw_host_jit_free() {
} } };
var limit = 65024;
var isRegion = (bytes) => bytes[0] === 75;
function createEmitter(module) {
  const { emit, input, output, stamp, memory } = new WebAssembly.Instance(module, host).exports;
  const heap = new Uint8Array(memory.buffer), from = input() >>> 0, to = output() >>> 0;
  const toModule = (bytes) => {
    if (!isRegion(bytes)) return bytes;
    let length = 0;
    if (bytes.length <= limit) {
      heap.set(bytes, from);
      length = emit(bytes.length) >>> 0;
    }
    if (!length) throw Error("Damaged region, or from another engine build");
    return heap.slice(to, to + length);
  };
  return { toModule, stamp: stamp() >>> 0 };
}

// modules.mjs
var stride = 20;
var base = 16 * stride * 4;
var slots = 1 << 18;
var jitCounters = ["livePacksBuilt", "livePackRegions", "livePackSwaps", "livePackSkippedStale", "livePackRepacks", "turbofanPretiered", "turbofanPretierMs", "dedupHits", "packProbeSoloNs", "packProbePackedNs"];
var liveHeader = 64;
var liveSlots = 8192;
var liveCpus = 12;

// jit-worker.mjs
var DIR_NAME = "tabphone-v10-jit-cache";
var FORMAT_VERSION = 2;
var RECORD_MAGIC = 1414548018;
var FLAG_LZ4 = 1;
var FLAG_UI = 2;
var RECORD_HDR = 24;
var MAX_OPFS_BYTES = 32 * 1024 * 1024;
var MAX_OPFS_ENTRIES = 16384;
var MAX_UI_OPFS_BYTES = 16 * 1024 * 1024;
var MAX_UI_OPFS_ENTRIES = 8192;
var MAX_MEM_CACHE = 24576;
var PREWARM_BATCH = 32;
var FALLBACK_SETTLE_MS = 18e4;
var MAX_CONCURRENT_HI = 8;
var MAX_CONCURRENT_LO_BOOT = 8;
var MAX_CONCURRENT_LO_POST = 4;
var ENABLE_CLUSTER_BROADCAST = true;
var MAX_CLUSTER_QUEUE = 128;
var SUPER_BATCH_MAX = 32;
var SUPER_BATCH_BYTES = 384 * 1024;
var SUPER_BATCH_FLUSH_NOW = 8;
var SUPER_BATCH_WAIT_MS = 2;
var UI_OPFS_FLUSH_MIN = 16;
var UI_CLUSTERS = [
  [2, 3, 4],
  // backboardd / compositor
  [5, 6, 7],
  // SpringBoard
  [8, 9, 10, 11]
  // foreground .app
];
function clusterSiblings(cpuId) {
  if (cpuId >= 2 && cpuId <= 4) return UI_CLUSTERS[0];
  if (cpuId >= 5 && cpuId <= 7) return UI_CLUSTERS[1];
  if (cpuId >= 8 && cpuId <= 11) return UI_CLUSTERS[2];
  return null;
}
var enc = new TextEncoder();
var lz4Hash = new Int32Array(1 << 14);
var lz4Scratch = new Uint8Array(65536 + 512);
var lz4Ready = false;
var lz4LoadPromise = null;
async function ensureLz4() {
  if (lz4Ready) return true;
  if (!lz4LoadPromise) {
    lz4LoadPromise = (async () => {
      if (typeof fetch !== "function" || typeof WebAssembly?.compile !== "function") return false;
      try {
        const res = await fetch(new URL("./lz4", import.meta.url));
        if (!res.ok) return false;
        const mod = await WebAssembly.compile(await res.arrayBuffer());
        lz4Ready = initLz4Wasm(mod);
        return lz4Ready;
      } catch {
        return false;
      }
    })();
  }
  return lz4LoadPromise;
}
var compiled = /* @__PURE__ */ new Map();
var persistedKeys = /* @__PURE__ */ new Set();
var uiPersistedKeys = /* @__PURE__ */ new Set();
var ports = /* @__PURE__ */ new Map();
var prewarmedItems = [];
var clusterPending = /* @__PURE__ */ new Map();
var clusterFlushTimer = null;
var hiQueue = [];
var loQueue = [];
var activeHi = 0;
var activeLo = 0;
var shardId = 0;
var shardCount = 1;
var superMergeEnabled = true;
var proactiveCluster = false;
var offThreadWarm = true;
var bootSuperWaitMs = SUPER_BATCH_WAIT_MS;
var postSuperWaitMs = 0;
var maxConcurrentHiPost = MAX_CONCURRENT_HI;
var loTouchPause = false;
var superBackpressure = false;
var eventYield = false;
var offvcpuEmit = false;
var emitter = null;
var emitterLoadPromise = null;
var emitterStamps = null;
var jitRam = null;
var superBatchTimer = null;
var loResumeTimer = null;
var live = null;
var counters = null;
var slotView = null;
var queued = /* @__PURE__ */ new Map();
var byId = /* @__PURE__ */ new Map();
var lastId = 0;
function count(name, n = 1) {
  if (counters) Atomics.add(counters, jitCounters.indexOf(name), n);
}
var warmMem32 = null;
var warmTable32 = null;
var warmMem64 = null;
var warmTable64 = null;
var warmPrefer64 = false;
var warmOk = 0;
var warmFail = 0;
var superBatches = 0;
var superMerged = 0;
function ensureWarmEnv(use64 = true) {
  if (!use64) {
    if (!warmMem32) {
      warmMem32 = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true });
      warmTable32 = new WebAssembly.Table({ initial: 1, element: "anyfunc" });
    }
    return { env: { memory: warmMem32, table: warmTable32 } };
  }
  if (!warmMem64) {
    warmMem64 = new WebAssembly.Memory({ initial: 1n, maximum: 262144n, shared: true, address: "i64" });
    warmTable64 = new WebAssembly.Table({ initial: 1n, element: "anyfunc", address: "i64" });
  }
  return { env: { memory: warmMem64, table: warmTable64 } };
}
function warmInstance(module) {
  try {
    return new WebAssembly.Instance(module, ensureWarmEnv(warmPrefer64));
  } catch {
    try {
      const alt = !warmPrefer64;
      const inst = new WebAssembly.Instance(module, ensureWarmEnv(alt));
      warmPrefer64 = alt;
      return inst;
    } catch {
      return null;
    }
  }
}
function prewarmModuleOffThread(module, exportNames) {
  if (!offThreadWarm || !exportNames || !exportNames.length) return null;
  const inst = warmInstance(module);
  if (!inst) {
    warmFail++;
    return null;
  }
  try {
    for (let i = 0; i < exportNames.length; i++) {
      const fn = inst.exports[exportNames[i]];
      if (typeof fn === "function") fn(0n, 0n, 0n, 0n);
    }
    warmOk += exportNames.length;
  } catch {
    warmFail++;
  }
  return inst;
}
var opfsHandle = null;
var opfsWritePos = 0;
var opfsMaxBytes = MAX_OPFS_BYTES;
var opfsMaxEntries = MAX_OPFS_ENTRIES;
var opfsEnabled = false;
var uiOpfsHandle = null;
var uiOpfsWritePos = 0;
var uiOpfsMaxBytes = MAX_UI_OPFS_BYTES;
var uiOpfsMaxEntries = MAX_UI_OPFS_ENTRIES;
var uiOpfsEnabled = false;
var bootSettled = false;
var jitReady = null;
var touchActiveView = null;
var lastWake = new Float64Array(32);
var pendingWakeTimers = new Array(32).fill(null);
var writeQueue = [];
var uiWriteQueue = [];
var writeTimer = null;
var settleTimer = null;
var uiUnflushed = 0;
var bootUnflushed = 0;
function dropCompiled(key) {
  byId.delete(compiled.get(key)?.id);
  compiled.delete(key);
}
function rememberCompiled(key, entry) {
  dropCompiled(key);
  while (compiled.size >= MAX_MEM_CACHE) dropCompiled(compiled.keys().next().value);
  entry.key = key;
  entry.id = ++lastId * 4 + shardId;
  entry.solo = entry.exportName === "f";
  entry.postBoot = bootSettled;
  entry.promise.then(() => {
    entry.ready = true;
  }, () => {
  });
  byId.set(entry.id, entry);
  compiled.set(key, entry);
}
function bytesEqual2(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const n = a.byteLength;
  let i = 0;
  if (n >= 4) {
    const av = new DataView(a.buffer, a.byteOffset, n);
    const bv = new DataView(b.buffer, b.byteOffset, n);
    for (; i + 4 <= n; i += 4) if (av.getUint32(i, true) !== bv.getUint32(i, true)) return false;
  }
  for (; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}
function enqueuePersist(key, bytes, isUi = false) {
  if (bytes.byteLength < 64 || bytes.byteLength > 65536) return;
  if (bootSettled && isUi) {
    if (!uiOpfsEnabled || !uiOpfsHandle || uiPersistedKeys.has(key) || uiPersistedKeys.size >= uiOpfsMaxEntries) return;
    uiPersistedKeys.add(key);
    persistedKeys.add(key);
    uiWriteQueue.push({ key, bytes, isUi: true });
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = setTimeout(drainPersist, 2500);
    return;
  }
  if (!opfsEnabled || !opfsHandle || persistedKeys.has(key) || persistedKeys.size >= opfsMaxEntries) return;
  persistedKeys.add(key);
  writeQueue.push({ key, bytes, isUi: !!isUi });
  if (bootSettled && !writeTimer) {
    writeTimer = setTimeout(drainPersist, 2500);
  }
}
function writeRecordToHandle(handle, writePos, maxBytes, item) {
  const rawLen = item.bytes.byteLength;
  const comp = rawLen >= 128 ? lz4Compress(item.bytes, lz4Hash, lz4Scratch, rawLen - 16) : null;
  const payload = comp || item.bytes;
  const recLen = RECORD_HDR + payload.byteLength;
  if (writePos + recLen > maxBytes) return -1;
  try {
    const rec = new Uint8Array(recLen);
    const dv = new DataView(rec.buffer);
    dv.setUint32(0, RECORD_MAGIC, true);
    dv.setUint32(4, Number(item.key >> 32n & 0xffffffffn), true);
    dv.setUint32(8, Number(item.key & 0xffffffffn), true);
    dv.setUint32(12, rawLen, true);
    dv.setUint32(16, (comp ? FLAG_LZ4 : 0) | (item.isUi ? FLAG_UI : 0), true);
    dv.setUint32(20, payload.byteLength, true);
    rec.set(payload, RECORD_HDR);
    const w = handle.write(rec, { at: writePos });
    return w === recLen ? writePos + recLen : -1;
  } catch {
    return -1;
  }
}
function drainPersist() {
  writeTimer = null;
  if (!uiWriteQueue.length && !writeQueue.length) return;
  if (activeHi + activeLo > 0 || hiQueue.length > 0 || touchActiveView && Atomics.load(touchActiveView, 0) !== 0) {
    writeTimer = setTimeout(drainPersist, 1500);
    return;
  }
  if (uiOpfsEnabled && uiOpfsHandle && uiWriteQueue.length) {
    const batch = uiWriteQueue.splice(0, 16);
    for (const item of batch) {
      const next = writeRecordToHandle(uiOpfsHandle, uiOpfsWritePos, uiOpfsMaxBytes, item);
      if (next < 0) {
        uiOpfsEnabled = false;
        uiWriteQueue.length = 0;
        break;
      }
      uiOpfsWritePos = next;
      uiUnflushed++;
    }
    if (!uiWriteQueue.length && uiUnflushed >= UI_OPFS_FLUSH_MIN) {
      uiUnflushed = 0;
      try {
        uiOpfsHandle.flush();
      } catch {
      }
    }
  }
  if (opfsEnabled && opfsHandle && writeQueue.length) {
    const batch = writeQueue.splice(0, 16);
    for (const item of batch) {
      const next = writeRecordToHandle(opfsHandle, opfsWritePos, opfsMaxBytes, item);
      if (next < 0) {
        opfsEnabled = false;
        writeQueue.length = 0;
        break;
      }
      opfsWritePos = next;
      bootUnflushed++;
    }
    if (!writeQueue.length && bootUnflushed >= 128) {
      bootUnflushed = 0;
      try {
        opfsHandle.flush();
      } catch {
      }
    }
  }
  if (uiWriteQueue.length || writeQueue.length) {
    writeTimer = setTimeout(drainPersist, 600);
  }
}
function flushClusterBroadcasts() {
  clusterFlushTimer = null;
  for (const [sib, items] of clusterPending) {
    if (!items.length) continue;
    const target = ports.get(sib);
    if (!target) {
      items.length = 0;
      continue;
    }
    const batch = items.splice(0, 16);
    try {
      target.postMessage({ t: "prewarm-batch", items: batch });
    } catch {
      items.length = 0;
    }
  }
  for (const items of clusterPending.values()) {
    if (items.length) {
      clusterFlushTimer = setTimeout(flushClusterBroadcasts, 4);
      break;
    }
  }
}
function broadcastToCluster(cpuId, key, entry, module, exportName = "f") {
  if (!ENABLE_CLUSTER_BROADCAST || !bootSettled) return;
  const sibs = clusterSiblings(cpuId);
  if (!sibs) return;
  entry.bmask = (entry.bmask || 0) | 1 << cpuId;
  let queued2 = false;
  for (const sib of sibs) {
    if (sib === cpuId) continue;
    const bit = 1 << sib;
    if (entry.bmask & bit) continue;
    if (!ports.has(sib)) continue;
    entry.bmask |= bit;
    let q = clusterPending.get(sib);
    if (!q) {
      q = [];
      clusterPending.set(sib, q);
    }
    if (q.length < MAX_CLUSTER_QUEUE) {
      q.push({ key, bytes: entry.bytes, module, exportName, id: entry.id });
      queued2 = true;
    }
  }
  if (queued2 && !clusterFlushTimer) {
    clusterFlushTimer = setTimeout(flushClusterBroadcasts, 2);
  }
}
function ensureEmitter() {
  if (emitter) return Promise.resolve(emitter);
  if (!offvcpuEmit) return Promise.resolve(null);
  if (!emitterLoadPromise) {
    emitterLoadPromise = (async () => {
      if (typeof fetch !== "function" || typeof WebAssembly?.compile !== "function") return null;
      try {
        const res = await fetch(new URL("./jit-emitter", import.meta.url));
        if (!res.ok) return null;
        const mod = await WebAssembly.compile(await res.arrayBuffer());
        emitter = createEmitter(mod);
        if (emitterStamps && shardId >= 0 && shardId < emitterStamps.length) {
          Atomics.store(emitterStamps, shardId, emitter.stamp | 0);
        }
        return emitter;
      } catch {
        return null;
      }
    })();
  }
  return emitterLoadPromise;
}
function toWasm(bytes) {
  if (!isRegion(bytes)) return bytes;
  if (!emitter) throw Error("Off-vCPU emitter not ready");
  return emitter.toModule(bytes);
}
function ringDoorbell(cpuId) {
  if (!jitReady) return;
  if (eventYield) {
    Atomics.or(jitReady, cpuId, 2);
    const word = Atomics.load(jitReady, 16 + cpuId) >>> 2;
    if (word && jitRam) {
      Atomics.or(jitRam, word, 1 << 27);
      Atomics.notify(jitRam, word);
    }
  } else {
    Atomics.store(jitReady, cpuId, 1);
  }
}
function wakeUiCpu(cpuId, isHi) {
  if (!jitReady || !bootSettled || !isHi || cpuId < 0 || cpuId >= 32) return;
  const now = performance.now();
  const elapsed = now - lastWake[cpuId];
  if (elapsed >= 2) {
    if (pendingWakeTimers[cpuId]) {
      clearTimeout(pendingWakeTimers[cpuId]);
      pendingWakeTimers[cpuId] = null;
    }
    lastWake[cpuId] = now;
    ringDoorbell(cpuId);
  } else if (!pendingWakeTimers[cpuId]) {
    const delay = Math.max(1, Math.ceil(2 - elapsed));
    pendingWakeTimers[cpuId] = setTimeout(() => {
      pendingWakeTimers[cpuId] = null;
      if (jitReady && bootSettled) {
        lastWake[cpuId] = performance.now();
        ringDoorbell(cpuId);
      }
    }, delay);
  }
}
function startCompileJob(job) {
  const { cpuId, port, slot, gen, key, bytes, hot, other, isHi } = job;
  let entry = compiled.get(key);
  let promise;
  let cached = false;
  let exportName = "f";
  let tiered = null;
  if (entry && bytesEqual2(entry.bytes, bytes)) {
    promise = entry.promise;
    exportName = entry.exportName || "f";
    cached = true;
    entry.bmask = (entry.bmask || 0) | 1 << cpuId;
    if (bootSettled && isHi) entry.postBoot = true;
    enqueuePersist(key, entry.bytes, isHi);
  } else {
    const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let modBytes;
    try {
      modBytes = toWasm(copy);
    } catch {
      try {
        port.postMessage({ t: "compile-error", slot, gen, key });
      } catch {
      }
      pumpQueues();
      return;
    }
    if (pretierable(isHi)) tiered = mergeWasmModules([modBytes], true);
    promise = tiered ? WebAssembly.compile(tiered.bytes).catch(() => WebAssembly.compile(modBytes)) : WebAssembly.compile(modBytes);
    entry = { bytes: copy, promise, exportName: "f", bmask: 1 << cpuId };
    rememberCompiled(key, entry);
    if (hot || isHi) enqueuePersist(key, copy, isHi);
  }
  if (isHi) activeHi++;
  else activeLo++;
  promise.then(
    (module) => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      if (!cached) queueTier(prewarmModuleOffThread(module, [exportName]), tiered);
      try {
        port.postMessage({ t: "compiled", slot, gen, key, bytes, module, exportName, other: !!other, hot: !!hot, cached, id: entry.id });
      } catch {
      }
      wakeUiCpu(cpuId, isHi);
      if (isHi && (proactiveCluster || other || cached)) broadcastToCluster(cpuId, key, entry, module, exportName);
      pumpQueues();
    },
    () => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      try {
        port.postMessage({ t: "compile-error", slot, gen, key });
      } catch {
      }
      pumpQueues();
    }
  );
}
function startSuperBatch(jobs, isHi) {
  const unique = [];
  const byKey = /* @__PURE__ */ new Map();
  let batchBytes = 0;
  for (const job of jobs) {
    const existing = compiled.get(job.key);
    if (existing && bytesEqual2(existing.bytes, job.bytes)) {
      startCompileJob(job);
      continue;
    }
    const copy = job.bytes instanceof Uint8Array ? job.bytes : new Uint8Array(job.bytes);
    const prev = byKey.get(job.key);
    if (prev && bytesEqual2(prev.copy, copy)) {
      prev.jobs.push(job);
      prev.hot = prev.hot || !!job.hot;
      prev.isHi = prev.isHi || !!job.isHi;
      continue;
    }
    const u = { key: job.key, copy, jobs: [job], hot: !!job.hot, isHi: !!job.isHi };
    unique.push(u);
    byKey.set(job.key, u);
    batchBytes += copy.byteLength;
  }
  if (unique.length === 0) return;
  if (unique.length === 1) {
    for (const job of unique[0].jobs) startCompileJob(job);
    return;
  }
  let wasmList;
  try {
    wasmList = unique.map((u) => toWasm(u.copy));
  } catch {
    for (const u of unique) for (const job of u.jobs) startCompileJob(job);
    return;
  }
  const res = mergeWasmModules(wasmList, pretierable(isHi));
  if (!res) {
    for (const u of unique) for (const job of u.jobs) startCompileJob(job);
    return;
  }
  for (const idx of res.skipped) {
    for (const job of unique[idx].jobs) startCompileJob(job);
  }
  const promise = WebAssembly.compile(res.bytes);
  const mergedMeta = [];
  for (const m of res.merged) {
    const u = unique[m.index];
    let bmask = 0;
    for (const j of u.jobs) bmask |= 1 << j.cpuId;
    const entry = { bytes: u.copy, promise, exportName: m.exportName, bmask };
    rememberCompiled(u.key, entry);
    if (u.hot || u.isHi) enqueuePersist(u.key, u.copy, u.isHi);
    mergedMeta.push({ u, entry, exportName: m.exportName });
  }
  if (isHi) activeHi++;
  else activeLo++;
  superBatches++;
  superMerged += mergedMeta.length;
  promise.then(
    (module) => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      queueTier(prewarmModuleOffThread(module, mergedMeta.map((m) => m.exportName)), res);
      const byCpu = /* @__PURE__ */ new Map();
      for (const { u, entry, exportName } of mergedMeta) {
        for (let ji = 0; ji < u.jobs.length; ji++) {
          const job = u.jobs[ji];
          let bucket = byCpu.get(job.cpuId);
          if (!bucket) {
            bucket = { port: job.port, isHi: !!job.isHi, items: [] };
            byCpu.set(job.cpuId, bucket);
          }
          bucket.isHi = bucket.isHi || !!job.isHi;
          bucket.items.push({
            slot: job.slot,
            gen: job.gen,
            key: job.key,
            bytes: u.copy,
            exportName,
            other: !!job.other,
            hot: !!job.hot,
            cached: ji > 0,
            id: entry.id
          });
        }
      }
      for (const [cid, bucket] of byCpu) {
        try {
          bucket.port.postMessage({ t: "compiled-super", module, items: bucket.items });
        } catch {
        }
        wakeUiCpu(cid, bucket.isHi);
      }
      for (const { u, entry, exportName } of mergedMeta) {
        if (u.isHi && (proactiveCluster || u.jobs.some((j) => j.other))) {
          broadcastToCluster(u.jobs[0].cpuId, u.key, entry, module, exportName);
        }
      }
      pumpQueues();
    },
    () => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      for (const { u } of mergedMeta) {
        dropCompiled(u.key);
        for (const job of u.jobs) startCompileJob(job);
      }
      pumpQueues();
    }
  );
}
function dequeue(queue) {
  const job = queue.shift();
  if (queued.get(job.key) === job) queued.delete(job.key);
  return [job, ...job.waiters ?? []];
}
function takeBatch(queue) {
  const out = [];
  let bytes = 0;
  for (let n = 0; queue.length && n < SUPER_BATCH_MAX; n++) {
    const nextBytes = queue[0].bytes?.byteLength || 0;
    if (out.length > 0 && bytes + nextBytes > SUPER_BATCH_BYTES) break;
    out.push(...dequeue(queue));
    bytes += nextBytes;
  }
  return out;
}
function scheduleBatchFlush(waitMs = SUPER_BATCH_WAIT_MS) {
  if (superBatchTimer) return;
  superBatchTimer = setTimeout(() => {
    superBatchTimer = null;
    pumpQueues(true);
  }, waitMs);
}
function pumpQueues(flushSmall = false) {
  const touchBusy = !!(bootSettled && touchActiveView && Atomics.load(touchActiveView, 0) !== 0);
  const hiCap = bootSettled ? maxConcurrentHiPost : MAX_CONCURRENT_HI;
  const loCap = bootSettled ? loTouchPause && touchBusy ? 0 : MAX_CONCURRENT_LO_POST : MAX_CONCURRENT_LO_BOOT;
  if (!superMergeEnabled) {
    while (hiQueue.length && activeHi < hiCap) {
      for (const job of dequeue(hiQueue)) startCompileJob(job);
    }
    while (loQueue.length && hiQueue.length === 0 && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
      for (const job of dequeue(loQueue)) startCompileJob(job);
    }
    if (loTouchPause && touchBusy && loQueue.length && !loResumeTimer) {
      loResumeTimer = setTimeout(() => {
        loResumeTimer = null;
        pumpQueues(true);
      }, 120);
    }
    return;
  }
  const hiWaitMs = bootSettled ? postSuperWaitMs : bootSuperWaitMs;
  const loWaitMs = bootSettled ? SUPER_BATCH_WAIT_MS : bootSuperWaitMs;
  while (hiQueue.length && activeHi < hiCap) {
    const bpWait = bootSettled && superBackpressure && activeHi >= 1 ? Math.max(1, hiWaitMs) : hiWaitMs;
    if (bpWait > 0 && !flushSmall && hiQueue.length < SUPER_BATCH_FLUSH_NOW) {
      scheduleBatchFlush(bpWait);
      break;
    }
    const batch = takeBatch(hiQueue);
    if (batch.length === 1) startCompileJob(batch[0]);
    else startSuperBatch(batch, true);
  }
  while (loQueue.length && hiQueue.length === 0 && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
    if (loWaitMs > 0 && !flushSmall && loQueue.length < SUPER_BATCH_FLUSH_NOW) {
      scheduleBatchFlush(loWaitMs);
      break;
    }
    const batch = takeBatch(loQueue);
    if (batch.length === 1) startCompileJob(batch[0]);
    else startSuperBatch(batch, false);
  }
  if (loTouchPause && touchBusy && loQueue.length && !loResumeTimer) {
    loResumeTimer = setTimeout(() => {
      loResumeTimer = null;
      pumpQueues(true);
    }, 120);
  }
  if ((hiQueue.length || loQueue.length && loCap > 0) && !superBatchTimer) {
    scheduleBatchFlush(hiQueue.length ? Math.max(1, hiWaitMs) : Math.max(1, loWaitMs));
  }
}
var UI_CPUS = UI_CLUSTERS.flat();
var IDLE_POLL_MS = 50;
var MAX_TIER_QUEUE = 512;
var PROBE_REGIONS = 32;
var PACK_MIN_GAIN = 1.15;
var tierQueue = [];
var packs = /* @__PURE__ */ new Set();
var turnChannel = new MessageChannel();
var idleTimer = null;
var driver = null;
var seenGen = null;
var seenAt = null;
var sec = (id, ...payload) => [id, payload.length, ...payload];
var WASM_HEAD = [0, 97, 115, 109, 1, 0, 0, 0];
var REGION_TYPE = [96, 4, 126, 126, 126, 126, 1, 126];
var ENV_TABLE = [3, 101, 110, 118, 5, 116, 97, 98, 108, 101, 1, 112, 0, 0];
var DRIVE_BODY = [
  1,
  1,
  127,
  // local i
  3,
  64,
  32,
  2,
  33,
  3,
  // do { i = n;
  3,
  64,
  66,
  0,
  66,
  0,
  66,
  0,
  66,
  0,
  //   do
  32,
  3,
  65,
  1,
  107,
  34,
  3,
  32,
  1,
  106,
  17,
  0,
  0,
  26,
  //     table[first + --i](0, 0, 0, 0);
  32,
  3,
  13,
  0,
  11,
  //   while (i);
  32,
  0,
  65,
  1,
  107,
  34,
  0,
  13,
  0,
  11,
  11
];
var DRIVER = Uint8Array.of(
  ...WASM_HEAD,
  ...sec(1, 2, ...REGION_TYPE, 96, 3, 127, 127, 127, 0),
  ...sec(2, 1, ...ENV_TABLE),
  ...sec(3, 1, 1),
  ...sec(7, 1, 1, 100, 0, 0),
  ...sec(10, 1, DRIVE_BODY.length, ...DRIVE_BODY)
);
function probeRegion(n) {
  const body = [0, 32, 1, 80, 4, 64, 66, 0, 15, 11, 66, 128 | n & 127, n >> 7, 11];
  return Uint8Array.of(
    ...WASM_HEAD,
    ...sec(1, 1, ...REGION_TYPE),
    ...sec(2, 2, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 0, 128, 128, 4, ...ENV_TABLE),
    ...sec(3, 1, 0),
    ...sec(7, 1, 1, 102, 0, 0),
    ...sec(10, 1, body.length, ...body)
  );
}
function newDriver(size) {
  const table = new WebAssembly.Table({ initial: size, element: "anyfunc" });
  return { table, drive: new WebAssembly.Instance(new WebAssembly.Module(DRIVER), { env: { table } }).exports.d };
}
function busy() {
  return activeHi + activeLo + hiQueue.length + loQueue.length > 0 || !!(touchActiveView && (Atomics.load(touchActiveView, 0) !== 0 || touchActiveView.length > 1 && Atomics.load(touchActiveView, 1) !== 0));
}
var sleep = (ms) => new Promise((resolve) => {
  idleTimer = setTimeout(resolve, ms);
});
var turn = () => new Promise((resolve) => {
  turnChannel.port1.onmessage = resolve;
  turnChannel.port2.postMessage(null);
});
function pretierable(isHi) {
  return !!live?.pretier && bootSettled && isHi;
}
function queueTier(inst, res) {
  if (!inst || !res) return;
  for (const m of res.merged) if (m.zeroSafe && tierQueue.length < MAX_TIER_QUEUE) tierQueue.push(inst.exports[m.exportName]);
}
async function tierUp(fn) {
  driver ??= newDriver(1);
  driver.table.set(0, fn);
  let calls = 0;
  let liftoff = 0;
  let wait = 4;
  const spent = (part) => calls >= live.calls * part || calls * liftoff >= live.budgetMs * 1e6 * part;
  while (!spent(1)) {
    while (busy()) await sleep(IDLE_POLL_MS);
    const start = performance.now();
    let n = 0;
    let ms = 0;
    do {
      driver.drive(128, 0, 1);
      n += 128;
      ms = performance.now() - start;
    } while (ms < 0.1 && n < 1024);
    calls += n;
    count("turbofanPretierMs", Math.round(ms * 1e3));
    const ns = ms * 1e6 / n;
    if (ns < 20 || spent(0.5) && ns * 8 < liftoff) {
      if (liftoff) count("turbofanPretiered");
      break;
    }
    liftoff = liftoff ? Math.min(liftoff, ns) : ns;
    if (!spent(0.5)) {
      await turn();
    } else {
      await sleep(wait);
      wait = Math.min(wait * 2, 32);
    }
  }
  driver.table.set(0, null);
}
function probePacking() {
  const visitor = (per) => {
    const { table, drive } = newDriver(PROBE_REGIONS);
    for (let i = 0; i < PROBE_REGIONS; i += per) {
      const raw = Array.from({ length: per }, (_, j) => probeRegion(per * PROBE_REGIONS + i + j));
      const { bytes, merged } = mergeWasmModules(raw, true);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), ensureWarmEnv(false));
      merged.forEach((m, j) => table.set(i + j, exports[m.exportName]));
    }
    drive(1, 0, PROBE_REGIONS);
    return () => {
      const start = performance.now();
      drive(128, 0, PROBE_REGIONS);
      return (performance.now() - start) * 1e6 / (128 * PROBE_REGIONS);
    };
  };
  const solo = visitor(1);
  const packed = visitor(16);
  let soloNs = Infinity;
  let packedNs = Infinity;
  for (let i = 0; i < 8; i++) {
    soloNs = Math.min(soloNs, solo());
    packedNs = Math.min(packedNs, packed());
  }
  count("packProbeSoloNs", Math.round(soloNs * 1e3));
  count("packProbePackedNs", Math.round(packedNs * 1e3));
}
function packingPays() {
  if (live.pack !== "auto") return true;
  const read = (name) => Atomics.load(counters, jitCounters.indexOf(name));
  return read("packProbeSoloNs") > read("packProbePackedNs") * PACK_MIN_GAIN;
}
async function scanSlots() {
  const now = performance.now();
  const where = /* @__PURE__ */ new Map();
  for (const cpuId of UI_CPUS) {
    if (!ports.has(cpuId)) continue;
    await turn();
    for (let i = cpuId * liveSlots, end = i + liveSlots; i < end; i++) {
      const gen = Atomics.load(slotView, i * 3);
      if (gen !== seenGen[i]) {
        seenGen[i] = gen;
        seenAt[i] = now;
      }
      const entry = gen && byId.get(slotView[i * 3 + 2]);
      if (!entry) continue;
      if (!where.has(entry)) where.set(entry, []);
      where.get(entry).push({ cpuId, slot: slotView[i * 3 + 1], gen, stable: now - seenAt[i] >= live.stableMs });
    }
  }
  return where;
}
async function nextPack() {
  const where = await scanSlots();
  for (const pack of packs) {
    const alive = pack.entries.filter((e) => where.has(e)).length;
    if (alive * 2 >= pack.entries.length) continue;
    packs.delete(pack);
    for (const e of pack.entries) e.solo = true;
    if (alive) count("livePackRepacks");
  }
  const size = live.packN >= 32 ? 32 : 16;
  for (const cluster of UI_CLUSTERS) {
    const ready = [];
    for (const [entry, at] of where) {
      if (!entry.solo || live.packPostBootOnly && !entry.postBoot || !at.some((p) => p.stable && cluster.includes(p.cpuId))) continue;
      if (ready.push(entry) === size) return ready;
    }
  }
  return null;
}
async function buildPack(entries) {
  for (const e of entries) e.solo = false;
  while (busy()) await sleep(IDLE_POLL_MS);
  let wasmList;
  try {
    wasmList = entries.map((e) => toWasm(e.bytes));
  } catch {
    return;
  }
  const steps = mergeSteps(wasmList, true);
  let step;
  while (!(step = steps.next()).done) {
    if (busy()) await sleep(IDLE_POLL_MS);
    else await turn();
  }
  if (!step.value) return;
  while (busy()) await sleep(IDLE_POLL_MS);
  const { bytes, merged } = step.value;
  const module = await WebAssembly.compile(bytes);
  const inst = warmInstance(module);
  if (!inst) return;
  for (const m of merged) {
    if (!m.zeroSafe) continue;
    while (busy()) await sleep(IDLE_POLL_MS);
    const fn = inst.exports[m.exportName];
    fn(0n, 0n, 0n, 0n);
    const wantTier = live.pretier && (entries[m.index]?.postBoot || live.pretierBoot);
    if (wantTier) {
      await tierUp(fn);
      if (live.tierPaceMs > 0) await sleep(live.tierPaceMs);
    } else {
      await turn();
    }
  }
  while (busy()) await sleep(IDLE_POLL_MS);
  const pack = { entries: merged.map((m) => entries[m.index]) };
  const promise = Promise.resolve(module);
  merged.forEach((m, i) => Object.assign(pack.entries[i], { promise, exportName: m.exportName }));
  packs.add(pack);
  count("livePacksBuilt");
  count("livePackRegions", merged.length);
  const where = await scanSlots();
  for (const cpuId of UI_CPUS) {
    const port = ports.get(cpuId);
    const held = pack.entries.filter((e) => e.bmask & 1 << cpuId);
    if (!port || !held.length) continue;
    const items = held.flatMap((e) => (where.get(e) ?? []).filter((p) => p.cpuId === cpuId).map((p) => ({ slot: p.slot, gen: p.gen, key: e.key, exportName: e.exportName })));
    port.postMessage({ t: "liveSuperSwap", module, items, regions: held.map((e) => ({ key: e.key, id: e.id, exportName: e.exportName })) });
    if (items.length) wakeUiCpu(cpuId, true);
  }
}
async function idleLoop() {
  const packing = !!slotView && packingPays();
  const graceMs = Math.max(0, Number(live?.postBootGraceMs || 0));
  const quietMs = Math.max(0, Number(live?.quietMs || 0));
  const tierPaceMs = Math.max(0, Number(live?.tierPaceMs || 0));
  const packPaceMs = Math.max(0, Number(live?.packPaceMs || 0));
  if (graceMs > 0) await sleep(graceMs + shardId * 250);
  let scanAt = 0;
  let idleSince = 0;
  let tierBurst = 0;
  while (ports.size) {
    try {
      if (busy()) {
        idleSince = 0;
        tierBurst = 0;
        await sleep(IDLE_POLL_MS);
      } else {
        const now = performance.now();
        if (!idleSince) idleSince = now;
        if (quietMs > 0 && now - idleSince < quietMs) {
          await sleep(IDLE_POLL_MS);
        } else if (tierQueue.length && (tierBurst < 4 || !packing || now < scanAt)) {
          await tierUp(tierQueue.pop());
          tierBurst++;
          if (tierPaceMs > 0) await sleep(tierPaceMs);
        } else if (packing && now >= scanAt) {
          tierBurst = 0;
          const entries = await nextPack();
          if (entries) {
            await buildPack(entries);
            if (packPaceMs > 0) await sleep(packPaceMs);
          } else {
            scanAt = performance.now() + Math.max(IDLE_POLL_MS, live.stableMs / 3);
          }
        } else if (tierQueue.length) {
          await tierUp(tierQueue.pop());
          if (tierPaceMs > 0) await sleep(tierPaceMs);
        } else {
          await sleep(IDLE_POLL_MS);
        }
      }
    } catch (e) {
      console.log(`[jit-worker s${shardId}] idle work failed: ${e?.message ?? e}`);
      await sleep(IDLE_POLL_MS);
    }
  }
}
function startIdleWork() {
  if (live?.pretier || slotView) void idleLoop();
}
function readOpfsRecords(handle, maxBytes, maxEntries, seenSet, secondarySet) {
  const out = [];
  const size = handle.getSize();
  if (size <= 0 || size > maxBytes) {
    if (size > maxBytes) handle.truncate(0);
    return { records: out, writePos: 0 };
  }
  const buf = new Uint8Array(size);
  const got = handle.read(buf, { at: 0 });
  const dv = new DataView(buf.buffer, buf.byteOffset, got);
  let pos = 0;
  while (pos + RECORD_HDR <= got && out.length < maxEntries) {
    const magic = dv.getUint32(pos, true);
    const hi = BigInt(dv.getUint32(pos + 4, true));
    const lo = BigInt(dv.getUint32(pos + 8, true));
    const rawLen = dv.getUint32(pos + 12, true);
    const flags = dv.getUint32(pos + 16, true);
    const compLen = dv.getUint32(pos + 20, true);
    const recLen = RECORD_HDR + compLen;
    if (magic !== RECORD_MAGIC || rawLen < 8 || rawLen > 65536 || compLen < 4 || compLen > 65536 + 64 || pos + recLen > got) break;
    const key = hi << 32n | lo;
    const payload = buf.subarray(pos + RECORD_HDR, pos + recLen);
    let bytes;
    if (flags & FLAG_LZ4) {
      bytes = lz4Decompress(payload, rawLen);
    } else {
      if (compLen !== rawLen) break;
      bytes = payload.slice();
    }
    if (!seenSet.has(key)) {
      seenSet.add(key);
      if (secondarySet) secondarySet.add(key);
      out.push({ key, bytes, isUi: !!(flags & FLAG_UI) });
    }
    pos += recLen;
  }
  if (pos < got) handle.truncate(pos);
  return { records: out, writePos: pos };
}
async function initOpfsPrewarm(engineDigest, maxBytes) {
  if (!engineDigest || !globalThis.navigator?.storage?.getDirectory) return;
  opfsMaxBytes = Math.max(512 * 1024, Math.ceil((maxBytes || MAX_OPFS_BYTES) / shardCount));
  opfsMaxEntries = Math.max(256, Math.ceil(MAX_OPFS_ENTRIES / shardCount));
  uiOpfsMaxBytes = Math.max(512 * 1024, Math.ceil(MAX_UI_OPFS_BYTES / shardCount));
  uiOpfsMaxEntries = Math.max(256, Math.ceil(MAX_UI_OPFS_ENTRIES / shardCount));
  const metaName = `meta-s${shardId}.json`;
  const logName = `cache-s${shardId}.bin`;
  const uiLogName = `ui-cache-s${shardId}.bin`;
  let prewarmRecords = [];
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: true });
    let match = false;
    try {
      const mh = await dir.getFileHandle(metaName, { create: false });
      const meta = JSON.parse(await (await mh.getFile()).text());
      match = meta?.version === FORMAT_VERSION && meta?.engineDigest === engineDigest && meta?.shard === shardId;
    } catch {
    }
    const logFile = await dir.getFileHandle(logName, { create: true });
    if (typeof logFile.createSyncAccessHandle !== "function") return;
    opfsHandle = await logFile.createSyncAccessHandle();
    try {
      const uiFile = await dir.getFileHandle(uiLogName, { create: true });
      if (typeof uiFile.createSyncAccessHandle === "function") {
        uiOpfsHandle = await uiFile.createSyncAccessHandle();
      }
    } catch {
    }
    if (!match) {
      opfsHandle.truncate(0);
      opfsHandle.flush();
      if (uiOpfsHandle) {
        uiOpfsHandle.truncate(0);
        uiOpfsHandle.flush();
      }
      const metaFile = await dir.getFileHandle(metaName, { create: true });
      const mh = await metaFile.createSyncAccessHandle();
      try {
        const bytes = enc.encode(JSON.stringify({ version: FORMAT_VERSION, engineDigest, shard: shardId }));
        mh.truncate(0);
        mh.write(bytes, { at: 0 });
        mh.flush();
      } finally {
        mh.close();
      }
      opfsWritePos = 0;
      uiOpfsWritePos = 0;
    } else {
      await ensureLz4();
      let postUiRecs = [];
      if (uiOpfsHandle) {
        const r = readOpfsRecords(uiOpfsHandle, uiOpfsMaxBytes, uiOpfsMaxEntries, uiPersistedKeys, persistedKeys);
        postUiRecs = r.records;
        uiOpfsWritePos = r.writePos;
      }
      const bootRes = readOpfsRecords(opfsHandle, opfsMaxBytes, opfsMaxEntries, persistedKeys, null);
      opfsWritePos = bootRes.writePos;
      const bootUiRecs = [];
      const bootOtherRecs = [];
      for (const rec of bootRes.records) {
        if (rec.isUi) bootUiRecs.push(rec);
        else bootOtherRecs.push(rec);
      }
      prewarmRecords = postUiRecs.concat(bootUiRecs, bootOtherRecs);
    }
    void ensureLz4();
    opfsEnabled = true;
    uiOpfsEnabled = !!uiOpfsHandle;
  } catch {
    try {
      opfsHandle?.close();
    } catch {
    }
    try {
      uiOpfsHandle?.close();
    } catch {
    }
    opfsHandle = null;
    uiOpfsHandle = null;
    opfsEnabled = false;
    uiOpfsEnabled = false;
    return;
  }
  const cpu0 = ports.get(0);
  if (!cpu0 || !prewarmRecords.length) return;
  if (offvcpuEmit) await ensureEmitter();
  for (let i = 0; i < prewarmRecords.length; i += PREWARM_BATCH) {
    const slice = prewarmRecords.slice(i, i + PREWARM_BATCH);
    const ok = [];
    let sliceWasm = null;
    if (superMergeEnabled && slice.length >= 2) {
      try {
        sliceWasm = slice.map((item) => toWasm(item.bytes));
      } catch {
        sliceWasm = null;
      }
    }
    const mergedRes = sliceWasm ? mergeWasmModules(sliceWasm) : null;
    if (mergedRes) {
      try {
        const superMod = await WebAssembly.compile(mergedRes.bytes);
        prewarmModuleOffThread(superMod, mergedRes.merged.map((m) => m.exportName));
        const promise = Promise.resolve(superMod);
        for (const m of mergedRes.merged) {
          const item = slice[m.index];
          const entry = { bytes: item.bytes, promise, exportName: m.exportName, bmask: 0 };
          rememberCompiled(item.key, entry);
          ok.push({ key: item.key, bytes: item.bytes, module: superMod, exportName: m.exportName, entry });
        }
        if (mergedRes.skipped.length) {
          const fallback = await Promise.all(mergedRes.skipped.map(async (idx) => {
            const item = slice[idx];
            try {
              const module = await WebAssembly.compile(toWasm(item.bytes));
              prewarmModuleOffThread(module, ["f"]);
              const entry = { bytes: item.bytes, promise: Promise.resolve(module), exportName: "f", bmask: 0 };
              rememberCompiled(item.key, entry);
              return { key: item.key, bytes: item.bytes, module, exportName: "f", entry };
            } catch {
              return null;
            }
          }));
          for (const f of fallback) if (f) ok.push(f);
        }
      } catch {
      }
    }
    if (!ok.length) {
      const results = await Promise.all(slice.map(async (item) => {
        try {
          const module = await WebAssembly.compile(toWasm(item.bytes));
          prewarmModuleOffThread(module, ["f"]);
          const entry = { bytes: item.bytes, promise: Promise.resolve(module), exportName: "f", bmask: 0 };
          rememberCompiled(item.key, entry);
          return { key: item.key, bytes: item.bytes, module, exportName: "f", entry };
        } catch {
          return null;
        }
      }));
      for (const r of results) if (r) ok.push(r);
    }
    if (ok.length) {
      for (const r of ok) {
        if (prewarmedItems.length < MAX_MEM_CACHE) prewarmedItems.push(r);
      }
      const msgItems = ok.map(({ key, bytes, module, exportName, entry }) => ({ key, bytes, module, exportName, id: entry.id }));
      for (const [cid, p] of ports) {
        try {
          p.postMessage({ t: "prewarm-batch", items: msgItems });
          const bit = 1 << cid;
          for (const r of ok) r.entry.bmask |= bit;
        } catch {
        }
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
}
function dripPrewarmToCpu(cpuId, port) {
  if (!prewarmedItems.length) return;
  const bit = 1 << cpuId;
  let idx = 0;
  const step = () => {
    if (ports.get(cpuId) !== port) return;
    const batch = [];
    while (idx < prewarmedItems.length && batch.length < PREWARM_BATCH) {
      const r = prewarmedItems[idx++];
      if (r.entry.bmask & bit) continue;
      r.entry.bmask |= bit;
      batch.push({ key: r.key, bytes: r.bytes, module: r.module, exportName: r.exportName || "f", id: r.entry.id });
    }
    if (batch.length) {
      try {
        port.postMessage({ t: "prewarm-batch", items: batch });
      } catch {
        return;
      }
    }
    if (idx < prewarmedItems.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}
function handlePortMessage(cpuId, port, data) {
  if (!data) return;
  if (data.t === "record") {
    enqueuePersist(data.key, data.bytes, !!data.ui || cpuId >= 2 && cpuId <= 11);
    return;
  }
  if (data.t !== "compile") return;
  const { slot, gen, key, bytes, hot, other } = data;
  const isHi = cpuId >= 2 && cpuId <= 11;
  const existing = compiled.get(key);
  if (existing && bytesEqual2(existing.bytes, bytes)) {
    const exportName = existing.exportName || "f";
    existing.bmask = (existing.bmask || 0) | 1 << cpuId;
    if (bootSettled && isHi) existing.postBoot = true;
    if (live?.dedup && !existing.ready) count("dedupHits");
    enqueuePersist(key, existing.bytes, isHi);
    existing.promise.then(
      (module) => {
        try {
          const xfer = bytes instanceof Uint8Array && bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer] : void 0;
          port.postMessage({ t: "compiled", slot, gen, key, bytes, module, exportName, other: !!other, hot: !!hot, cached: true, id: existing.id }, xfer);
        } catch {
        }
        wakeUiCpu(cpuId, isHi);
        if (isHi) broadcastToCluster(cpuId, key, existing, module, exportName);
      },
      () => {
        try {
          port.postMessage({ t: "compile-error", slot, gen, key });
        } catch {
        }
      }
    );
    return;
  }
  const job = { cpuId, port, slot, gen, key, bytes, hot, other, isHi };
  if (live?.dedup) {
    const twin = queued.get(key);
    if (twin && bytesEqual2(twin.bytes, bytes)) {
      count("dedupHits");
      if (twin.isHi || !isHi) {
        twin.waiters.push(job);
        return;
      }
    }
    job.waiters = [];
    queued.set(key, job);
  }
  if (isHi) hiQueue.push(job);
  else loQueue.push(job);
  pumpQueues();
}
self.onmessage = ({ data }) => {
  if (!data) return;
  if (data.t === "init") {
    shardId = Number.isInteger(data.shard) ? data.shard : 0;
    shardCount = Math.max(1, Number(data.numShards || 1));
    if (typeof data.superMerge === "boolean") superMergeEnabled = data.superMerge;
    if (typeof data.proactiveCluster === "boolean") proactiveCluster = data.proactiveCluster;
    if (typeof data.offThreadWarm === "boolean") offThreadWarm = data.offThreadWarm;
    if (Number.isFinite(data.bootSuperWaitMs) && data.bootSuperWaitMs >= 0) {
      bootSuperWaitMs = Math.min(20, Math.floor(data.bootSuperWaitMs));
    }
    if (Number.isFinite(data.postSuperWaitMs) && data.postSuperWaitMs >= 0) {
      postSuperWaitMs = Math.min(20, Math.floor(data.postSuperWaitMs));
    }
    if (Number.isFinite(data.maxConcurrentHiPost) && data.maxConcurrentHiPost >= 1) {
      maxConcurrentHiPost = Math.min(MAX_CONCURRENT_HI, Math.floor(data.maxConcurrentHiPost));
    }
    if (typeof data.loTouchPause === "boolean") loTouchPause = data.loTouchPause;
    if (typeof data.superBackpressure === "boolean") superBackpressure = data.superBackpressure;
    if (typeof data.eventYield === "boolean") eventYield = data.eventYield;
    if (typeof data.offvcpuEmit === "boolean") offvcpuEmit = data.offvcpuEmit;
    if (data.emitterStamps instanceof SharedArrayBuffer) {
      emitterStamps = new Int32Array(data.emitterStamps);
    }
    if (offvcpuEmit) void ensureEmitter();
    if (data.touchActive instanceof SharedArrayBuffer) {
      touchActiveView = new Int32Array(data.touchActive, 0, data.touchActive.byteLength >= 8 ? 2 : 1);
    }
    live = data.live || null;
    if (live && data.jitLive) {
      counters = new Int32Array(data.jitLive, 0, jitCounters.length);
      if (data.jitLive.byteLength > liveHeader) {
        slotView = new Int32Array(data.jitLive, liveHeader);
        seenGen = new Int32Array(liveCpus * liveSlots);
        seenAt = new Float64Array(liveCpus * liveSlots);
        if (live.pack === "auto" && shardId === 0) {
          try {
            probePacking();
          } catch {
          }
        }
      }
    }
    if (data.port) {
      ports.set(0, data.port);
      data.port.onmessage = (ev) => handlePortMessage(0, data.port, ev.data);
    }
    if (data.opfsJit && data.engineDigest) {
      initOpfsPrewarm(data.engineDigest, data.maxBytes);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        bootSettled = true;
        startIdleWork();
        if (writeQueue.length && !writeTimer) writeTimer = setTimeout(drainPersist, 200);
      }, FALLBACK_SETTLE_MS);
    }
    return;
  }
  if (data.t === "boot-settled") {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (!bootSettled) {
      bootSettled = true;
      if (offThreadWarm) console.log(`[jit-worker s${shardId}] off-thread Liftoff prewarm: ok=${warmOk} fail=${warmFail} mode=${warmPrefer64 ? "wasm64" : "wasm32"} super=${superBatches}/${superMerged}`);
      if (writeQueue.length && !writeTimer) writeTimer = setTimeout(drainPersist, 250);
      startIdleWork();
    }
    return;
  }
  if (data.t === "attach-ready" && data.buffer instanceof SharedArrayBuffer && Number.isFinite(data.byteOffset)) {
    jitReady = new Int32Array(data.buffer, data.byteOffset, 32);
    jitRam = new Int32Array(data.buffer);
    return;
  }
  if (data.t === "attach" && data.port) {
    const cpuId = data.cpu;
    ports.get(cpuId)?.close();
    ports.set(cpuId, data.port);
    data.port.onmessage = (ev) => handlePortMessage(cpuId, data.port, ev.data);
    if (prewarmedItems.length) dripPrewarmToCpu(cpuId, data.port);
    return;
  }
  if (data.t === "close") {
    if (superBatchTimer) {
      clearTimeout(superBatchTimer);
      superBatchTimer = null;
    }
    if (loResumeTimer) {
      clearTimeout(loResumeTimer);
      loResumeTimer = null;
    }
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (clusterFlushTimer) {
      clearTimeout(clusterFlushTimer);
      clusterFlushTimer = null;
    }
    for (let i = 0; i < pendingWakeTimers.length; i++) {
      if (pendingWakeTimers[i]) {
        clearTimeout(pendingWakeTimers[i]);
        pendingWakeTimers[i] = null;
      }
    }
    clusterPending.clear();
    drainPersist();
    try {
      opfsHandle?.flush();
    } catch {
    }
    try {
      opfsHandle?.close();
    } catch {
    }
    try {
      uiOpfsHandle?.flush();
    } catch {
    }
    try {
      uiOpfsHandle?.close();
    } catch {
    }
    opfsHandle = null;
    uiOpfsHandle = null;
    for (const p of ports.values()) p.close();
    ports.clear();
  }
};
