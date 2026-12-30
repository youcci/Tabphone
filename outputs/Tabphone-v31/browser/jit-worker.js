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
function lz4Compress(src2, hashTable = null, outBuf = null, maxOut = 0) {
  const srcLen = src2.byteLength;
  if (srcLen === 0) return new Uint8Array(0);
  const limit2 = maxOut > 0 ? maxOut : lz4CompressBound(srcLen);
  if (wasmInst && srcLen <= 16 * 1024 * 1024) {
    const dstCap = limit2 + 32;
    const srcAligned = srcLen + 15 & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + dstCap) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(src2, ptr);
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
        const v = src2[s] | src2[s + 1] << 8 | src2[s + 2] << 16 | src2[s + 3] << 24;
        const h = Math.imul(v, 2654435761) >>> HASH_SHIFT;
        const ref = table[h];
        table[h] = s;
        if (ref >= 0 && s - ref <= MAX_DISTANCE && src2[ref] === src2[s] && src2[ref + 1] === src2[s + 1] && src2[ref + 2] === src2[s + 2] && src2[ref + 3] === src2[s + 3]) {
          matchPos = ref;
          break;
        }
        s += step;
        step = searchMatchNb++ >>> 6;
      }
      if (matchPos < 0) break;
      while (s > anchor && matchPos > 0 && src2[s - 1] === src2[matchPos - 1]) {
        s--;
        matchPos--;
      }
      const litLen = s - anchor;
      const dist = s - matchPos;
      let m = s + MIN_MATCH;
      let r = matchPos + MIN_MATCH;
      while (m < matchLimit && src2[m] === src2[r]) {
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
        dst.set(src2.subarray(anchor, s), d);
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
        const v2 = src2[p] | src2[p + 1] << 8 | src2[p + 2] << 16 | src2[p + 3] << 24;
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
    dst.set(src2.subarray(anchor, srcLen), d);
    d += lastLit;
  }
  return outBuf ? dst.subarray(0, d) : dst.slice(0, d);
}
function lz4Decompress(src2, rawLen, outBuf = null) {
  const dst = outBuf ?? new Uint8Array(rawLen);
  if (dst.byteLength < rawLen) throw Error("LZ4 destination too small");
  if (rawLen === 0) {
    if (src2.byteLength !== 0) throw Error("LZ4 trailing bytes");
    return dst.subarray(0, 0);
  }
  if (wasmInst && rawLen <= 16 * 1024 * 1024 && src2.byteLength <= 17 * 1024 * 1024) {
    const srcAligned = src2.byteLength + 15 & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + rawLen) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(src2, ptr);
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_decompress(ptr, src2.byteLength, dstPtr, rawLen);
      if (n < 0) throw Error("LZ4 decode error " + n);
      dst.set(wasmMemU8.subarray(dstPtr, dstPtr + rawLen), 0);
      return dst.subarray(0, rawLen);
    }
  }
  const srcLen = src2.byteLength;
  let s = 0;
  let d = 0;
  while (s < srcLen) {
    const token = src2[s++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        if (s >= srcLen) throw Error("LZ4 truncated literal length");
        b = src2[s++];
        litLen += b;
      } while (b === 255);
    }
    if (s + litLen > srcLen || d + litLen > rawLen) {
      throw Error("LZ4 literal bounds exceeded");
    }
    if (litLen > 0) {
      dst.set(src2.subarray(s, s + litLen), d);
      s += litLen;
      d += litLen;
    }
    if (s >= srcLen) break;
    if (s + 2 > srcLen) throw Error("LZ4 truncated match offset");
    const dist = src2[s] | src2[s + 1] << 8;
    s += 2;
    if (dist === 0 || dist > d) throw Error("LZ4 invalid match offset");
    let matchLen = (token & 15) + MIN_MATCH;
    if ((token & 15) === 15) {
      let b;
      do {
        if (s >= srcLen) throw Error("LZ4 truncated match length");
        b = src2[s++];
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
var BRANCH_HINTS = "metadata.code.branch_hint";
var PROBE_CHAIN = new Array(32).fill(159);
var TIER_PROBE = [68, 0, 0, 0, 0, 0, 0, 0, 64, ...PROBE_CHAIN, 26];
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
  let hintSec = null;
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
    } else if (secId === 0) {
      const len = readUleb(bytes, secStart, secEnd);
      if (!len || len.pos + len.val > secEnd) return null;
      const name = String.fromCharCode(...bytes.subarray(len.pos, len.pos + Math.min(len.val, 64)));
      if (name === BRANCH_HINTS) hintSec = bytes.subarray(len.pos + len.val, secEnd);
    } else {
      return null;
    }
    pos = secEnd;
  }
  if (!typeSec || !importSec || !funcTypes || !codeBodies || funcTypes[0] !== 0) return null;
  return { importSec, funcTypes, hasGlobal, codeBodies, hints: hintSec && readHints(hintSec, codeBodies) };
}
function readHints(buf, bodies) {
  const end = buf.byteLength;
  const hints = bodies.map(() => []);
  let pos = 0;
  const next = () => {
    const n = readUleb(buf, pos, end);
    pos = n ? n.pos : end + 1;
    return n ? n.val : -1;
  };
  let lastFunc = -1;
  for (let funcs = next(); funcs > 0; funcs--) {
    const f = next();
    if (f <= lastFunc || f >= bodies.length) return null;
    lastFunc = f;
    let lastAt = -1;
    for (let n = next(); n > 0; n--) {
      const at2 = next();
      const size = next();
      const value = buf[pos++];
      const op = bodies[f][at2];
      if (at2 <= lastAt || size !== 1 || !(value <= 1) || op !== 4 && op !== 13) return null;
      lastAt = at2;
      hints[f].push([at2, value]);
    }
  }
  return pos === end ? hints : null;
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
function relocateBody(body, funcDelta, globalDelta, guard = null, hints = []) {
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
          if (guard && label.val === depth) return relocateBody(body, funcDelta, globalDelta, null, hints);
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
    const tail = [15, 11, ...TIER_PROBE];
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
  let src2 = 0;
  let dst = 0;
  for (const p of patches) {
    if (p.start > src2) {
      out.set(body.subarray(src2, p.start), dst);
      dst += p.start - src2;
    }
    out.set(p.bytes, dst);
    dst += p.bytes.length;
    src2 = p.end;
  }
  if (src2 < end) out.set(body.subarray(src2, end), dst);
  for (const hint of hints) {
    let at2 = hint[0];
    for (const p of patches) if (p.end <= hint[0]) at2 += p.bytes.length - (p.end - p.start);
    hint[0] = guard && hint[0] === guard.start + 3 ? guard.start + 5 : at2;
  }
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
  const hintsOut = [];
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
        const rb = relocateBody(p.codeBodies[b], funcBase, p.hasGlobal ? globalBase : 0, zeroSafe ? guards[b] : null, p.hints?.[b]);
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
    const tiers = zeroSafe && !relocBodies.some(zeroCpuGuard) ? 1 + guards[0].calls.length : 0;
    const size = Math.min(...relocBodies.map((b) => b.byteLength));
    merged.push(tailGuard ? { index, exportName, zeroSafe, tiers, size } : { index, exportName });
    p.hints?.forEach((hints, f) => {
      if (hints.length) hintsOut.push({ funcIdx: funcBase + f, hints });
    });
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
  const hintSection = [];
  if (hintsOut.length) {
    const payload = [BRANCH_HINTS.length, ...Array.from(BRANCH_HINTS, (c) => c.charCodeAt(0))];
    writeUleb(payload, hintsOut.length);
    for (const { funcIdx, hints } of hintsOut) {
      writeUleb(payload, funcIdx);
      writeUleb(payload, hints.length);
      for (const [at3, value] of hints) {
        writeUleb(payload, at3);
        payload.push(1, value);
      }
    }
    hintSection.push(0);
    writeUleb(hintSection, payload.length);
    for (const b of payload) hintSection.push(b);
  }
  const codeCountBytes = [];
  writeUleb(codeCountBytes, bodiesOut.length);
  let codePayloadLen = codeCountBytes.length;
  for (let i = 0; i < bodiesOut.length; i++) {
    const blen = bodiesOut[i].byteLength;
    codePayloadLen += ulebSize(blen) + blen;
  }
  const codeHdr = [10];
  writeUleb(codeHdr, codePayloadLen);
  const totalSize = 8 + UNIFIED_TYPE_SECTION.byteLength + importHdr.length + refImport.byteLength + funcHdr.length + funcPayload.length + (globalHdr ? globalHdr.length + globalCountBytes.length + totalGlobals * CANONICAL_GLOBAL_ENTRY.byteLength : 0) + exportHdr.length + exportPayload.length + hintSection.length + codeHdr.length + codePayloadLen;
  const out = new Uint8Array(totalSize);
  let at2 = 0;
  const put = (arr) => {
    out.set(arr, at2);
    at2 += arr.length;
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
  put(hintSection);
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

// wasm-coloring.mjs
var MAX_DUMMIES = 64;
var WASM_HEAD = [0, 97, 115, 109, 1, 0, 0, 0];
var EMPTY_TYPE = [96, 0, 0];
var DUMMY_BODIES = new Uint8Array(3 * MAX_DUMMIES).map((_, i) => [2, 0, 11][i % 3]);
function dummiesFor(key, mod) {
  let x = BigInt.asUintN(64, key) >> 4n;
  x = BigInt.asUintN(64, (x ^ x >> 30n) * 0xbf58476d1ce4e5b9n);
  x = BigInt.asUintN(64, (x ^ x >> 27n) * 0x94d049bb133111ebn);
  return 1 + Number((x ^ x >> 31n) % BigInt(mod));
}
var src = null;
var at = 0;
function refuse() {
  throw Error("Not a module this can color");
}
function uleb() {
  let value = 0;
  for (let scale = 1; scale < 2 ** 35; scale *= 128) {
    const b = src[at++] ?? refuse();
    value += (b & 127) * scale;
    if (b < 128) return value;
  }
  return refuse();
}
function leb(value) {
  const out = [];
  do {
    out.push(value % 128 + 128);
    value = Math.floor(value / 128);
  } while (value);
  out[out.length - 1] -= 128;
  return out;
}
function emptyType(n) {
  let empty = n;
  for (let i = 0; i < n; i++) {
    if (src[at++] !== 96) refuse();
    let values = 0;
    for (let side = 0; side < 2; side++) {
      for (let k = uleb(); k > 0; k--, values++) {
        const type = src[at++];
        if (!(type >= 123 && type <= 127) && type !== 112 && type !== 111) refuse();
      }
    }
    if (!values && empty === n) empty = i;
  }
  return empty;
}
function transform(count2) {
  if (WASM_HEAD.some((b, i) => src[i] !== b)) refuse();
  const parts = [WASM_HEAD];
  let type = -1;
  let longer = 0;
  for (at = WASM_HEAD.length; at < src.length; ) {
    const start = at;
    const id = src[at++];
    const stop = uleb() + at;
    if (stop > src.length) refuse();
    if (id === 1 || id === 3 || id === 10) {
      const n = uleb();
      const list = at;
      let more = count2;
      let tail = DUMMY_BODIES.subarray(0, 3 * count2);
      if (id === 1) {
        type = emptyType(n);
        if (at !== stop || type > 127) refuse();
        more = type === n ? 1 : 0;
        tail = more ? EMPTY_TYPE : [];
      } else if (id === 3) {
        tail = new Uint8Array(count2).fill(type);
      }
      if (type < 0 || list > stop) refuse();
      const total = leb(n + more);
      parts.push([id], leb(total.length + stop - list + tail.length), total, src.subarray(list, stop), tail);
      longer++;
    } else {
      parts.push(src.subarray(start, stop));
    }
    at = stop;
  }
  if (longer !== 3) refuse();
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let to = 0;
  for (const part of parts) {
    out.set(part, to);
    to += part.length;
  }
  return out;
}
function colorWasmModule(bytes, dummyCount) {
  if (!Number.isInteger(dummyCount) || dummyCount < 1 || dummyCount > MAX_DUMMIES) return bytes;
  src = bytes;
  try {
    return transform(dummyCount);
  } catch {
    return bytes;
  } finally {
    src = null;
  }
}

// modules.mjs
var stride = 20;
var base = 16 * stride * 4;
var slots = 1 << 18;
var jitCounters = [
  "livePacksBuilt",
  "livePackRegions",
  "livePackSwaps",
  "livePackSkippedStale",
  "livePackRepacks",
  "turbofanPretiered",
  "turbofanPretierMs",
  "dedupHits",
  "packProbeSoloNs",
  "packProbePackedNs",
  "opfsLoadedUnique",
  "opfsUniqueHits",
  "opfsBytesWritten",
  "tfBeforeInstall",
  "tfHeld",
  "tfHeldCapped",
  "tfHeldMs",
  "coloredModules",
  "coloredDummiesTotal",
  "colorSkipped",
  "tfUiWaited",
  "tfUiPromoted",
  "tfUiCapped",
  "tfUiWaitMs",
  "bgBootDeferred",
  "opfsMigrated",
  "tfActivePromoted",
  "tfActiveMs",
  "tfActivePreempted",
  "fgPrioServed",
  "bgDeferred",
  "opfsWritesDeferred",
  "opfsFlushCount"
];
var liveHeader = 256;
var liveSlots = 8192;
var liveCpus = 12;
function foregroundCpu(id) {
  return id === 0 || id >= 2 && id <= 11;
}
var firstBgCpu = 12;
function colorModule(bytes, key, mod, counters2) {
  if (!mod) return bytes;
  const count2 = (name, n2) => Atomics.add(counters2, jitCounters.indexOf(name), n2);
  const n = dummiesFor(key, mod), out = colorWasmModule(bytes, n);
  if (out === bytes) count2("colorSkipped", 1);
  else {
    count2("coloredModules", 1);
    count2("coloredDummiesTotal", n);
  }
  return out;
}

// jit-worker.mjs
var DIR_NAME = "tabphone-v10-jit-cache";
var FORMAT_VERSION = 3;
var RECORD_MAGIC = 1414548019;
var FLAG_LZ4 = 1;
var RECORD_HDR = 28;
var MASK_AT = 24;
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
var WRITE_DELAY_MS = 2500;
var WRITE_BATCH = 128;
var WRITE_BATCH_BUSY = 16;
var DIRTY_MAX = 4 * 1024 * 1024;
var DEFER_MAX_MS = 15e3;
var DRIP_BYTES = 64 * 1024;
var BG_WAIT_MS = 100;
var PREWARM_WAIT_MS = 8;
var COMPILE_TIMEOUT_MS = 5e3;
var COMPILE_GIVE_UP_MS = 15e3;
var PROFILE_MAX = 1024;
var UI_MASK = 4092;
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
var seedMigrate = true;
var fgPrio = false;
var heldAt = -1;
var opfsFgDefer = false;
var bgBootSkip = false;
var bootHeld = /* @__PURE__ */ new Map();
var colorMod = 0;
var colorUiOnly = false;
var colorMaxMerge = 0;
var deferSince = 0;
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
var newLog = (syncAt) => ({ handle: null, end: 0, count: 0, maxBytes: 0, maxEntries: 0, queue: [], unsynced: 0, syncAt });
var uiLog = newLog(UI_OPFS_FLUSH_MIN);
var bootLog = newLog(128);
var saved = /* @__PURE__ */ new Map();
var opfsOn = false;
var identity = "";
var profileHandle = null;
var profileDirty = false;
var cacheBytes = 0;
var sentBytes = new Float64Array(32);
var bootSettled = false;
var jitReady = null;
var touchActiveView = null;
var lastWake = new Float64Array(32);
var pendingWakeTimers = new Array(32).fill(null);
var writeTimer = null;
var settleTimer = null;
var settling = false;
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
  entry.uses = 0;
  entry.promise.then((module) => {
    entry.module = module;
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
function persist(key, bytes, cpuId, uses = 1) {
  if (live?.tfActiveTierup) noteUse(key, cpuId, uses);
  if (!opfsOn) return;
  const bit = 1 << cpuId;
  let rec = saved.get(key);
  if (rec?.unused) {
    rec.unused = false;
    count("opfsUniqueHits");
  }
  if (!rec) {
    const log = bootSettled && bit & UI_MASK ? uiLog : bootLog;
    if (!bytes || bytes.byteLength < 64 || bytes.byteLength > 65536 || log.count >= log.maxEntries) return;
    log.count++;
    rec = { key, bytes, mask: 0, uses: 0, log, at: -1, queued: false };
    saved.set(key, rec);
  }
  if (profileHandle && bit & UI_MASK) {
    rec.uses += uses;
    profileDirty = true;
  }
  if (!(rec.mask & bit)) {
    rec.mask |= bit;
    if (!rec.queued) rec.log.queue.push(rec);
    rec.queued = true;
  }
  if (bootSettled && (rec.queued || profileDirty)) scheduleWrite();
}
function encodeRecord({ key, bytes, mask }) {
  const rawLen = bytes.byteLength;
  const comp = rawLen >= 128 ? lz4Compress(bytes, lz4Hash, lz4Scratch, rawLen - 16) : null;
  const payload = comp || bytes;
  const rec = new Uint8Array(RECORD_HDR + payload.byteLength);
  const dv = new DataView(rec.buffer);
  [RECORD_MAGIC, Number(key >> 32n), Number(key & 0xffffffffn), rawLen, comp ? FLAG_LZ4 : 0, payload.byteLength, mask].forEach((word, i) => dv.setUint32(i * 4, word, true));
  rec.set(payload, RECORD_HDR);
  return rec;
}
function writeLog(log, max) {
  const put = (bytes, at3) => {
    if (log.handle.write(bytes, { at: at3 }) !== bytes.byteLength) throw Error("Short OPFS write");
    count("opfsBytesWritten", bytes.byteLength);
  };
  const parts = [];
  let end = log.end;
  for (const rec of log.queue.splice(0, max)) {
    rec.queued = false;
    if (rec.at >= 0) {
      const mask = new Uint8Array(4);
      new DataView(mask.buffer).setUint32(0, rec.mask, true);
      put(mask, rec.at + MASK_AT);
      log.unsynced++;
      continue;
    }
    const part = encodeRecord(rec);
    if (end + part.byteLength > log.maxBytes) {
      log.maxEntries = 0;
      saved.delete(rec.key);
      continue;
    }
    parts.push(part);
    rec.at = end;
    rec.bytes = null;
    end += part.byteLength;
  }
  if (!parts.length) return;
  const block = new Uint8Array(end - log.end);
  let at2 = 0;
  for (const part of parts) {
    block.set(part, at2);
    at2 += part.byteLength;
  }
  put(block, log.end);
  log.end = end;
  log.unsynced += parts.length;
}
function syncLog(log) {
  log.unsynced = 0;
  log.handle.flush();
  count("opfsFlushCount");
}
function scheduleWrite(ms = WRITE_DELAY_MS) {
  writeTimer ??= setTimeout(writeStep, ms);
}
function dripSize(queue) {
  let n = 0;
  let bytes = 0;
  while (n < Math.min(queue.length, WRITE_BATCH_BUSY)) {
    bytes += RECORD_HDR + (queue[n].at < 0 ? queue[n].bytes.byteLength : 0);
    if (n && bytes > DRIP_BYTES) break;
    n++;
  }
  return n;
}
function deferWrites() {
  const waiting = [...uiLog.queue, ...bootLog.queue];
  if (!waiting.length && !profileDirty && !uiLog.unsynced && !bootLog.unsynced) return;
  const now = performance.now();
  deferSince ||= now;
  const dirty = waiting.reduce((n, rec) => n + (rec.at < 0 ? rec.bytes.byteLength : 4), 0);
  if (waiting.length && (dirty >= DIRTY_MAX || now - deferSince >= DEFER_MAX_MS)) {
    const log = uiLog.queue.length ? uiLog : bootLog;
    writeLog(log, dripSize(log.queue));
    deferSince = now;
  } else {
    count("opfsWritesDeferred");
  }
  scheduleWrite(500);
}
function writeStep() {
  writeTimer = null;
  if (!opfsOn) return;
  const calm = !busy();
  try {
    if (opfsFgDefer && !calm) {
      deferWrites();
      return;
    }
    deferSince = 0;
    for (const log of [uiLog, bootLog]) writeLog(log, calm || settling ? WRITE_BATCH : WRITE_BATCH_BUSY);
    if (uiLog.queue.length + bootLog.queue.length) {
      scheduleWrite(calm || settling ? 20 : 500);
      return;
    }
    settling = false;
    if (calm) {
      for (const log of [uiLog, bootLog]) if (log.unsynced >= (opfsFgDefer ? 1 : log.syncAt)) syncLog(log);
      saveProfile();
    } else if (profileDirty) {
      scheduleWrite();
    }
  } catch {
    opfsOn = false;
  }
}
function flushWrites() {
  if (!opfsOn) return;
  deferSince = 0;
  try {
    for (const log of [uiLog, bootLog]) while (log.queue.length) writeLog(log, WRITE_BATCH);
    saveProfile();
    for (const log of [uiLog, bootLog]) if (log.unsynced) syncLog(log);
    profileHandle?.flush();
  } catch {
    opfsOn = false;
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
      target.postMessage({ t: "prewarm-batch", cluster: true, items: batch });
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
function broadcastToCluster(cpuId, key, entry) {
  if (!ENABLE_CLUSTER_BROADCAST || !bootSettled) return;
  const sibs = clusterSiblings(cpuId);
  if (!sibs) return;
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
      q.push({ key, bytes: entry.bytes, module: entry.module, exportName: entry.exportName, id: entry.id });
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
function tfReady(entry) {
  if (entry.turbofan) count("tfBeforeInstall");
  return !!entry.turbofan;
}
function refuse2(jobs) {
  for (const { port, slot, gen, key } of jobs) {
    try {
      port.postMessage({ t: "compile-error", slot, gen, key });
    } catch {
    }
  }
}
function sendCompiled(job, entry, cached) {
  const { cpuId, port, slot, gen, key, bytes, hot, other, isHi } = job;
  const { module, exportName, id } = entry;
  const xfer = bytes !== entry.bytes && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer] : [];
  try {
    port.postMessage({ t: "compiled", slot, gen, key, bytes, module, exportName, other: !!other, hot: !!hot, cached, id, opfs: !!entry.rec, tfReady: tfReady(entry) }, xfer);
  } catch {
    refuse2([job]);
  }
  wakeUiCpu(cpuId, isHi);
  if (isHi && (proactiveCluster || other || cached)) broadcastToCluster(cpuId, key, entry);
}
function answerCached(job, entry) {
  const { cpuId, key, isHi } = job;
  entry.bmask |= 1 << cpuId;
  if (bootSettled && isHi) entry.postBoot = true;
  entry.promise.then(
    () => {
      persist(key, entry.bytes, cpuId);
      install([entry], null, [job], () => sendCompiled(job, entry, true));
    },
    // If its super-module failed, it is compiled alone by now. Alone it would only fail again.
    () => entry.solo ? refuse2([job]) : startCompileJob(job)
  );
}
var colored = (bytes, key, mask) => colorModule(bytes, key, colorUiOnly && !(mask & (1 << firstBgCpu) - 1) ? 0 : colorMod, counters);
var coloredMerge = (res, key, mask) => res.merged.length <= colorMaxMerge ? colored(res.bytes, key, mask) : res.bytes;
async function compileAlone(raw, key, mask, entry, guard) {
  const res = guard ? mergeWasmModules([raw], true) : null;
  if (res) {
    try {
      const module = await WebAssembly.compile(colored(res.bytes, key, mask));
      const { tiers, size } = res.merged[0];
      Object.assign(entry, { tiers, size });
      return module;
    } catch {
    }
  }
  return WebAssembly.compile(colored(raw, key, mask));
}
function inTime(compile) {
  let timer;
  const limit2 = fgPrio ? COMPILE_TIMEOUT_MS : COMPILE_GIVE_UP_MS;
  const late = new Promise((_, reject) => {
    timer = setTimeout(reject, limit2, Error("Compile timed out"));
  });
  return Promise.race([compile, late]).finally(() => clearTimeout(timer));
}
function compileEnded(fg) {
  if (fg) activeHi = Math.max(0, activeHi - 1);
  else activeLo = Math.max(0, activeLo - 1);
}
function startCompileJob(job) {
  const { cpuId, key, bytes, hot, isHi, fg } = job;
  const existing = compiled.get(key);
  if (existing && bytesEqual2(existing.bytes, bytes)) {
    answerCached(job, existing);
    return;
  }
  const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let raw;
  try {
    raw = toWasm(copy);
  } catch {
    refuse2([job]);
    return;
  }
  const entry = { bytes: copy, exportName: "f", bmask: 1 << cpuId };
  entry.promise = inTime(compileAlone(raw, key, entry.bmask, entry, pretierable(isHi)));
  rememberCompiled(key, entry);
  if (fg) activeHi++;
  else activeLo++;
  entry.promise.then(
    (module) => {
      compileEnded(fg);
      if (hot || isHi) persist(key, copy, cpuId);
      install([entry], prewarmModuleOffThread(module, ["f"]), [job], () => sendCompiled(job, entry, false));
      pumpQueues();
    },
    () => {
      compileEnded(fg);
      if (compiled.get(key) === entry) dropCompiled(key);
      refuse2([job]);
      pumpQueues();
    }
  ).catch(() => refuse2([job]));
}
function startSuperBatch(jobs, fg) {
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
  let res = null;
  try {
    res = mergeWasmModules(unique.map((u) => toWasm(u.copy)), pretierable(jobs.some((job) => job.isHi)));
  } catch {
  }
  if (!res) {
    for (const u of unique) for (const job of u.jobs) startCompileJob(job);
    return;
  }
  for (const idx of res.skipped) {
    for (const job of unique[idx].jobs) startCompileJob(job);
  }
  const mask = jobs.reduce((bits, job) => bits | 1 << job.cpuId, 0);
  const promise = inTime(WebAssembly.compile(coloredMerge(res, unique[res.merged[0].index].key, mask)));
  const mergedMeta = [];
  for (const { index, exportName, tiers, size } of res.merged) {
    const u = unique[index];
    let bmask = 0;
    for (const j of u.jobs) bmask |= 1 << j.cpuId;
    const entry = { bytes: u.copy, promise, exportName, bmask, tiers, size };
    rememberCompiled(u.key, entry);
    mergedMeta.push({ u, entry, exportName });
  }
  if (fg) activeHi++;
  else activeLo++;
  superBatches++;
  superMerged += mergedMeta.length;
  promise.then(
    (module) => {
      compileEnded(fg);
      const jobs2 = [];
      for (const { u, entry, exportName } of mergedMeta) {
        u.jobs.forEach((job, i) => {
          if (u.hot || u.isHi) persist(u.key, u.copy, job.cpuId);
          jobs2.push(Object.assign(job, { entry, exportName, cached: i > 0 }));
        });
      }
      const inst = prewarmModuleOffThread(module, mergedMeta.map((m) => m.exportName));
      install(mergedMeta.map((m) => m.entry), inst, jobs2, (ready) => {
        for (const [cpuId, list] of Map.groupBy(ready, (job) => job.cpuId)) {
          const items = list.map(({ slot, gen, key, other, hot, entry, exportName, cached }) => ({ slot, gen, key, bytes: entry.bytes, exportName, other: !!other, hot: !!hot, cached, id: entry.id, tfReady: tfReady(entry) }));
          try {
            list[0].port.postMessage({ t: "compiled-super", module, items });
          } catch {
            refuse2(list);
          }
          wakeUiCpu(cpuId, list.some((job) => job.isHi));
        }
        for (const job of ready) {
          if (job.isHi && (proactiveCluster || job.other)) broadcastToCluster(job.cpuId, job.key, job.entry);
        }
      });
      pumpQueues();
    },
    () => {
      compileEnded(fg);
      for (const { u } of mergedMeta) {
        dropCompiled(u.key);
        for (const job of u.jobs) startCompileJob(job);
      }
      pumpQueues();
    }
  ).catch(() => refuse2(mergedMeta.flatMap(({ u }) => u.jobs)));
}
function dequeue(queue) {
  const job = queue.shift();
  if (queued.get(job.key) === job) queued.delete(job.key);
  if (fgPrio && queue === hiQueue && loQueue.length) count("fgPrioServed");
  if (queue === loQueue && job.at <= heldAt) count("bgDeferred");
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
function backgroundWaits() {
  if (!fgPrio || !bootSettled || !loQueue.length || hiQueue.length + activeHi === 0) return false;
  const now = performance.now();
  if (now - loQueue[0].at >= BG_WAIT_MS) return false;
  heldAt = now;
  return true;
}
function pumpQueues(flushSmall = false) {
  const touchBusy = !!(bootSettled && touchActiveView && Atomics.load(touchActiveView, 0) !== 0);
  const hiCap = bootSettled ? maxConcurrentHiPost : MAX_CONCURRENT_HI;
  const loCap = bootSettled ? loTouchPause && touchBusy ? 0 : MAX_CONCURRENT_LO_POST : MAX_CONCURRENT_LO_BOOT;
  const oneByOne = fgPrio && bootSettled;
  if (!superMergeEnabled) {
    while (hiQueue.length && activeHi < hiCap) {
      for (const job of dequeue(hiQueue)) startCompileJob(job);
    }
    while (loQueue.length && hiQueue.length === 0 && !backgroundWaits() && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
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
  while (loQueue.length && hiQueue.length === 0 && !backgroundWaits() && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
    if (loWaitMs > 0 && !flushSmall && (oneByOne || loQueue.length < SUPER_BATCH_FLUSH_NOW)) {
      scheduleBatchFlush(loWaitMs);
      break;
    }
    const batch = takeBatch(loQueue);
    if (batch.length === 1) startCompileJob(batch[0]);
    else startSuperBatch(batch, false);
    if (oneByOne) break;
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
var TIER_BURST = 1024;
var TIER_CHECKS = 5;
var TIER_WAIT_MS = 250;
var PROBE_REGIONS = 32;
var PACK_MIN_GAIN = 1.15;
var tierQueue = [];
var entryOf = /* @__PURE__ */ new WeakMap();
var candidates = /* @__PURE__ */ new Set();
var activeEntry = null;
var activeSpent = 0;
var packs = /* @__PURE__ */ new Set();
var turnChannel = new MessageChannel();
var turns = [];
var driver = null;
var yardstick = null;
var burning = Promise.resolve();
var storedTiering = Promise.resolve();
var holding = 0;
var seenGen = null;
var seenAt = null;
var sec = (id, ...payload) => [id, payload.length, ...payload];
var WASM_HEAD2 = [0, 97, 115, 109, 1, 0, 0, 0];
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
  ...WASM_HEAD2,
  ...sec(1, 2, ...REGION_TYPE, 96, 3, 127, 127, 127, 0),
  ...sec(2, 1, ...ENV_TABLE),
  ...sec(3, 1, 1),
  ...sec(7, 1, 1, 100, 0, 0),
  ...sec(10, 1, DRIVE_BODY.length, ...DRIVE_BODY)
);
function regionOf(...body) {
  return Uint8Array.of(
    ...WASM_HEAD2,
    ...sec(1, 1, ...REGION_TYPE),
    ...sec(2, 2, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 0, 128, 128, 4, ...ENV_TABLE),
    ...sec(3, 1, 0),
    ...sec(7, 1, 1, 102, 0, 0),
    ...sec(10, 1, body.length, ...body)
  );
}
var probeRegion = (n) => regionOf(0, 32, 1, 80, 4, 64, 66, 0, 15, 11, 66, 128 | n & 127, n >> 7, 11);
var YARDSTICK = regionOf(0, 32, 0, 66, 2, 132, 185, ...PROBE_CHAIN, 189, 11);
function newDriver(size) {
  const table = new WebAssembly.Table({ initial: size, element: "anyfunc" });
  return { table, drive: new WebAssembly.Instance(new WebAssembly.Module(DRIVER), { env: { table } }).exports.d };
}
function compiling() {
  return activeHi + activeLo + hiQueue.length + loQueue.length + holding > 0;
}
function gesture() {
  return !!(touchActiveView && (Atomics.load(touchActiveView, 0) !== 0 || touchActiveView.length > 1 && Atomics.load(touchActiveView, 1) !== 0));
}
function busy() {
  return compiling() || gesture();
}
var sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});
async function quiet() {
  while (ports.size && busy()) await sleep(IDLE_POLL_MS);
}
function turn() {
  turnChannel.port1.onmessage ??= () => turns.shift()();
  return new Promise((resolve) => {
    turns.push(resolve);
    turnChannel.port2.postMessage(null);
  });
}
function pretierable(isHi) {
  return !!live && (live.tfBeforeInstall || (live.pretier || live.tfActiveTierup || live.tfUiWait) && bootSettled && isHi);
}
function timeCalls(fn, n, target = fn) {
  driver ??= newDriver(1);
  driver.table.set(0, fn);
  const start = performance.now();
  driver.drive(n, 0, 1);
  const ms = performance.now() - start;
  driver.table.set(0, null);
  count("turbofanPretierMs", Math.round(ms * 1e3));
  if (entryOf.get(target) === activeEntry) {
    activeSpent += ms;
    count("tfActiveMs", Math.round(ms * 1e3));
  }
  return ms;
}
function chain() {
  return yardstick ??= new WebAssembly.Instance(new WebAssembly.Module(YARDSTICK), ensureWarmEnv(false)).exports.f;
}
async function promoted(fn, tiers) {
  chain();
  const n = Math.ceil(TIER_BURST / tiers);
  for (let i = 0; i < TIER_CHECKS; i++) {
    if (timeCalls(fn, n) * 8 >= timeCalls(yardstick, n, fn) * (tiers + 3)) return false;
    await turn();
    if (entryOf.get(fn) === activeEntry) await activeSlice();
  }
  return true;
}
function regionFn(inst, entry) {
  const fn = inst.exports[entry.exportName];
  entryOf.set(fn, entry);
  return fn;
}
async function activeSlice() {
  for (let yielded = false; ports.size; ) {
    if (compiling()) {
      if (!yielded) count("tfActivePreempted");
      yielded = true;
    } else if (activeSpent < live.tfActiveBudgetMs) {
      return;
    }
    await sleep(live.tfActivePaceMs);
    activeSpent = 0;
  }
}
function clearance(entry) {
  return entry === activeEntry ? activeSlice() : quiet();
}
async function tierUp(fn) {
  const entry = entryOf.get(fn);
  const { tiers, size } = entry;
  const burn = async () => {
    if (!entry.urgent) await clearance(entry);
    if (await promoted(fn, tiers)) return true;
    const enough = live.calls * 1024 / Math.max(size, 300);
    const n = Math.ceil(TIER_BURST / tiers);
    let bursts = 1;
    let best = Infinity;
    do {
      if (!entry.urgent) await clearance(entry);
      best = Math.min(best, timeCalls(fn, n));
      bursts++;
      await turn();
    } while (bursts * n < enough && bursts * best < live.budgetMs * tiers);
    return false;
  };
  let done = await (entry.urgent ? burning = burning.then(burn, burn) : burn());
  for (let waited = 0; !done && waited < TIER_WAIT_MS; ) {
    const wait = Math.max(1, waited / 4);
    await sleep(wait);
    waited += wait;
    if (!entry.urgent) await clearance(entry);
    done = await promoted(fn, tiers);
    if (done) count("turbofanPretiered");
    if (done && entry === activeEntry && !entry.turbofan) count("tfActivePromoted");
  }
  entry.tiered = true;
  entry.turbofan ||= done;
  return done;
}
function promoteNow(entry, inst) {
  return entry.tiering ??= (async () => {
    entry.urgent = true;
    try {
      await tierUp(regionFn(inst ?? warmInstance(entry.module), entry));
    } catch {
      entry.tiered = true;
    }
  })();
}
var UI_BURST = 128;
var UI_WARMUP = 32;
var UI_DROP = 2.5;
var uiWarming = [];
var warming = false;
var chainEach = Infinity;
function warmForUi(entry, inst) {
  return entry.uiWarm ??= new Promise((resolve) => {
    const start = performance.now();
    uiWarming.push({ entry, fn: regionFn(inst, entry), start, calls: 0, hits: 0, burnt: 0, next: 0, resolve });
    if (!warming) void warmLoop();
  });
}
function timeChain() {
  const ms = timeCalls(chain(), TIER_BURST);
  chainEach = Math.min(chainEach, ms / TIER_BURST);
  return ms;
}
function warmStep(region, sliceMs) {
  const { entry, fn, start } = region;
  const { tfUiCapMs, tfUiCalls } = live;
  const burn = tfUiCalls * 0.75;
  let spent = 0;
  do {
    if (performance.now() - start >= tfUiCapMs) return "capped";
    const warmup = region.burnt && !region.hits ? UI_WARMUP : 0;
    if (entry.tiered || region.calls + warmup + UI_BURST > tfUiCalls) return "done";
    if (warmup) spent += timeCalls(fn, warmup);
    const ms = timeCalls(fn, UI_BURST);
    region.calls += warmup + UI_BURST;
    spent += ms;
    if (ms / UI_BURST * UI_DROP > chainEach) {
      region.hits = 0;
    } else if (++region.hits === 1) {
      spent += timeChain();
    } else {
      entry.tiered = entry.turbofan = true;
      count("tfUiPromoted");
      return "done";
    }
  } while ((region.hits || region.calls < burn) && spent < sliceMs);
  if (region.calls >= burn) {
    const now = performance.now();
    region.burnt ||= now;
    region.next = Math.min(now + Math.max(1, now - region.burnt), start + tfUiCapMs);
  }
  return "";
}
async function warmLoop() {
  warming = true;
  try {
    await turn();
    if (chainEach === Infinity) timeChain();
    while (uiWarming.length) {
      let sliceEnd = performance.now() + live.tfUiSliceMs;
      for (const region of [...uiWarming]) {
        if (performance.now() < region.next) continue;
        let over = "done";
        try {
          over = warmStep(region, sliceEnd - performance.now());
        } catch {
          region.entry.tiered = true;
        }
        if (over) {
          uiWarming.splice(uiWarming.indexOf(region), 1);
          region.entry.uiWarm = null;
          region.resolve(over);
        }
        if (performance.now() < sliceEnd) {
          await turn();
        } else {
          await sleep(0);
          sliceEnd = performance.now() + live.tfUiSliceMs;
        }
      }
      if (uiWarming.length) await sleep(1);
    }
  } finally {
    warming = false;
  }
}
var HELD = ["tfHeld", "tfHeldCapped", "tfHeldMs"];
var UI_HELD = ["tfUiWaited", "tfUiCapped", "tfUiWaitMs"];
async function hold(ready, capMs, jobs, deliver, [held, capped, heldMs] = HELD) {
  if (capMs > 0) {
    const start = performance.now();
    let timer;
    holding++;
    const cap = new Promise((resolve) => {
      timer = setTimeout(resolve, capMs, "capped");
    });
    if (await Promise.race([ready, cap]) === "capped") count(capped, jobs.length);
    clearTimeout(timer);
    holding--;
    count(held, jobs.length);
    count(heldMs, Math.round((performance.now() - start) * 1e3) * jobs.length);
  }
  deliver(jobs);
}
function install(entries, inst, jobs, deliver) {
  const cold = bootSettled && jobs.some((job) => job.isHi) ? entries.filter((e) => e.tiers && !e.tiered) : [];
  if (!live?.tfBeforeInstall || !cold.length) {
    if (live?.pretier && inst) for (const entry of cold) {
      if (tierQueue.length < MAX_TIER_QUEUE) tierQueue.push(regionFn(inst, entry));
    }
    const fresh = live?.tfUiWait ? cold.filter((e) => e.uiWarm || inst && e.uiWarm === void 0) : [];
    if (fresh.length) {
      const others = jobs.filter((job) => !job.isHi);
      if (others.length) deliver(others);
      const ready2 = Promise.all(fresh.map((entry) => warmForUi(entry, inst))).then((ends) => ends.find((why) => why === "capped"), () => {
      });
      void hold(ready2, live.tfUiCapMs, jobs.filter((job) => job.isHi), deliver, UI_HELD);
      return;
    }
    deliver(jobs);
    return;
  }
  const ready = Promise.all(cold.map((entry) => promoteNow(entry, inst)));
  const capMs = (job) => !job.isHi ? 0 : job.keep ? live.tfInstallCapMs : live.tfFreshCapMs;
  for (const [ms, group] of Map.groupBy(jobs, capMs)) void hold(ready, ms, group, deliver);
}
function probePacking() {
  const visitor = (per) => {
    const { table, drive } = newDriver(PROBE_REGIONS);
    for (let i = 0; i < PROBE_REGIONS; i += per) {
      const raw = Array.from({ length: per }, (_, j) => probeRegion(per * PROBE_REGIONS + i + j));
      const { bytes, merged } = mergeWasmModules(raw) ?? { bytes: raw[0], merged: [{ exportName: "f" }] };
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
    for (const [entry, at2] of where) {
      if (!entry.solo || live.packPostBootOnly && !entry.postBoot || !at2.some((p) => p.stable && cluster.includes(p.cpuId))) continue;
      if (ready.push(entry) === size) return ready;
    }
  }
  return null;
}
async function buildPack(entries) {
  for (const e of entries) e.solo = false;
  await quiet();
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
  await quiet();
  const { bytes, merged } = step.value;
  const module = await WebAssembly.compile(bytes);
  const inst = warmInstance(module);
  if (!inst) return;
  for (const m of merged) {
    if (!m.zeroSafe) continue;
    await quiet();
    const fn = regionFn(inst, m);
    fn(0n, 0n, 0n, 0n);
    const wantTier = live.pretier && m.tiers && (entries[m.index]?.postBoot || live.pretierBoot);
    if (wantTier) {
      await tierUp(fn);
      if (live.tierPaceMs > 0) await sleep(live.tierPaceMs);
    } else {
      await turn();
    }
  }
  await quiet();
  const pack = { entries: merged.map((m) => entries[m.index]) };
  const promise = Promise.resolve(module);
  merged.forEach(({ exportName, tiers, size, tiered, turbofan }, i) => {
    Object.assign(pack.entries[i], { promise, module, exportName, tiers, size, tiered, turbofan, tiering: null, urgent: false });
  });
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
async function tierNext() {
  const fn = tierQueue.pop();
  if (!entryOf.get(fn).tiered) await tierUp(fn);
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
          await tierNext();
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
          await tierNext();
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
function noteUse(key, cpuId, uses) {
  const entry = bootSettled && 1 << cpuId & UI_MASK && compiled.get(key);
  if (!entry) return;
  entry.uses += uses;
  if (!entry.tiers || entry.tiered) return;
  candidates.delete(entry);
  candidates.add(entry);
  if (candidates.size > MAX_TIER_QUEUE) candidates.delete(candidates.values().next().value);
}
function hottest() {
  let best = null;
  let most = 0;
  for (const entry of candidates) {
    if (entry.tiered || entry.tiering) {
      candidates.delete(entry);
      continue;
    }
    const cpus = UI_CPUS.filter((id) => entry.bmask & 1 << id).length;
    const heat = entry.uses * cpus / (1024 + entry.bytes.byteLength);
    if (heat >= most) [best, most] = [entry, heat];
  }
  candidates.delete(best);
  return best;
}
async function activeLoop() {
  while (ports.size) {
    if (!gesture() || !candidates.size) {
      await sleep(IDLE_POLL_MS);
      continue;
    }
    await activeSlice();
    const entry = gesture() && hottest();
    if (!entry) continue;
    activeEntry = entry;
    try {
      const i = tierQueue.findIndex((fn) => entryOf.get(fn) === entry);
      await tierUp(i < 0 ? regionFn(warmInstance(entry.module), entry) : tierQueue.splice(i, 1)[0]);
    } catch {
      entry.tiered = true;
    }
    activeEntry = null;
    await sleep(live.tfActivePaceMs);
    activeSpent = 0;
  }
}
function startIdleWork() {
  if (live?.pretier || slotView) void idleLoop();
  if (live?.tfActiveTierup) void activeLoop();
}
function readLog(log) {
  const size = log.handle.getSize();
  const buf = new Uint8Array(size > log.maxBytes ? 0 : size);
  const got = log.handle.read(buf, { at: 0 });
  const dv = new DataView(buf.buffer);
  const out = [];
  let pos = 0;
  while (pos + RECORD_HDR <= got && log.count < log.maxEntries) {
    const [magic, keyHi, keyLo, rawLen, flags, compLen, mask] = Array.from({ length: 7 }, (_, i) => dv.getUint32(pos + i * 4, true));
    const next = pos + RECORD_HDR + compLen;
    if (magic !== RECORD_MAGIC || rawLen < 64 || rawLen > 65536 || next > got || !mask || mask > 65535) break;
    const payload = buf.subarray(pos + RECORD_HDR, next);
    let bytes;
    try {
      bytes = flags & FLAG_LZ4 ? lz4Decompress(payload, rawLen) : payload.slice();
    } catch {
      break;
    }
    if (bytes.byteLength !== rawLen) break;
    const key = BigInt(keyHi) << 32n | BigInt(keyLo);
    if (!saved.has(key)) {
      const rec = { key, bytes: null, mask, uses: 0, log, at: pos, queued: false };
      saved.set(key, rec);
      out.push({ rec, bytes });
    }
    log.count++;
    pos = next;
  }
  if (pos < size) log.handle.truncate(pos);
  log.end = pos;
  return out;
}
function readText(handle) {
  const bytes = new Uint8Array(handle.getSize());
  handle.read(bytes, { at: 0 });
  return new TextDecoder().decode(bytes);
}
function writeText(handle, text) {
  handle.truncate(0);
  handle.write(enc.encode(text), { at: 0 });
}
function saveProfile() {
  if (!profileDirty) return;
  profileDirty = false;
  const rows = [...saved.values()].filter((rec) => rec.uses > 0).sort((a, b) => b.uses - a.uses).slice(0, PROFILE_MAX).map(({ key, mask, uses }) => [key.toString(16).padStart(16, "0"), mask & UI_MASK, uses]);
  writeText(profileHandle, `${identity}
${JSON.stringify(rows)}`);
}
function readProfile() {
  let rows = null;
  try {
    const [head, body] = readText(profileHandle).split("\n");
    if (head === identity) rows = JSON.parse(body);
  } catch {
  }
  const positive = (n) => Number.isInteger(n) && n > 0;
  if (!Array.isArray(rows) || rows.length > PROFILE_MAX || !rows.every((row) => Array.isArray(row) && row.length === 3 && /^[0-9a-f]{16}$/.test(row[0]) && positive(row[1]) && !(row[1] & ~UI_MASK) && positive(row[2]))) return;
  for (const [key, mask, uses] of rows) {
    const rec = saved.get(BigInt(`0x${key}`));
    if (rec) Object.assign(rec, { mask: rec.mask | mask, uses });
  }
}
function prewarmSlices(loaded) {
  const slices = [];
  const lanes = [...UI_CLUSTERS.map(() => []), []];
  const rank = ({ rec }) => rec.log === uiLog ? 2 : (rec.mask & UI_MASK) !== 0 ? 1 : 0;
  const ordered = [...loaded].sort((a, b) => rank(b) - rank(a) || b.rec.uses - a.rec.uses);
  for (const item of ordered) {
    const cluster = (item.rec.mask & UI_MASK) !== 0 ? UI_CLUSTERS.findIndex((cpus) => cpus.some((id) => item.rec.mask & 1 << id)) : -1;
    const lane = lanes.at(cluster);
    if (!lane.length) slices.push(lane);
    if (lane.push(item) === PREWARM_BATCH) lanes[lanes.indexOf(lane)] = [];
  }
  return slices;
}
async function compileStored(slice, guard) {
  const raws = slice.map(({ bytes }) => {
    try {
      return toWasm(bytes);
    } catch {
      return null;
    }
  });
  const made = [];
  const add = ({ rec, bytes }, module, info) => {
    const entry = { bytes, promise: Promise.resolve(module), module, bmask: 0, rec, ...info };
    rec.unused = true;
    rememberCompiled(rec.key, entry);
    made.push(entry);
  };
  const res = superMergeEnabled ? mergeWasmModules(raws, guard) : null;
  const mask = slice.reduce((bits, { rec }) => bits | rec.mask, 0);
  let alone = [...raws.keys()];
  if (res) {
    try {
      const module = await WebAssembly.compile(coloredMerge(res, slice[res.merged[0].index].rec.key, mask));
      for (const { index, exportName, tiers, size } of res.merged) add(slice[index], module, { exportName, tiers, size });
      alone = res.skipped;
    } catch {
    }
  }
  await Promise.all(alone.map(async (i) => {
    if (!raws[i]) return;
    const info = { exportName: "f" };
    try {
      add(slice[i], await compileAlone(raws[i], slice[i].rec.key, slice[i].rec.mask, info, guard), info);
    } catch {
    }
  }));
  return made;
}
async function tierStored(fns) {
  for (const fn of fns) {
    if (!ports.size) return;
    const entry = entryOf.get(fn);
    if (!entry.tiers || entry.tiered) continue;
    await tierUp(fn);
    await sleep(live.tierPaceMs || 0);
  }
}
function closeOpfs() {
  opfsOn = false;
  for (const handle of [uiLog.handle, bootLog.handle, profileHandle]) {
    try {
      handle?.close();
    } catch {
    }
  }
  uiLog.handle = bootLog.handle = profileHandle = null;
}
var isWasmMagic = (b) => b && b.byteLength >= 4 && b[0] === 0 && b[1] === 97 && b[2] === 115 && b[3] === 109;
var isDescMagic = (b) => b && b.byteLength >= 48 && b[0] === 75 && b[1] === 74 && b[2] === 82 && b[3] === 50;
function peekLogsAreDescriptors(logs) {
  let seen = 0;
  for (const log of logs) {
    const size = log.handle.getSize();
    if (!size) continue;
    if (size > log.maxBytes) return false;
    const buf = new Uint8Array(size);
    const got = log.handle.read(buf, { at: 0 });
    const dv = new DataView(buf.buffer);
    let pos = 0;
    while (pos + RECORD_HDR <= got && seen < log.maxEntries) {
      const [magic, , , rawLen, flags, compLen, mask] = Array.from({ length: 7 }, (_, i) => dv.getUint32(pos + i * 4, true));
      const next = pos + RECORD_HDR + compLen;
      if (magic !== RECORD_MAGIC || rawLen < 64 || rawLen > 65536 || next > got || !mask || mask > 65535) break;
      const payload = buf.subarray(pos + RECORD_HDR, next);
      let bytes;
      try {
        bytes = flags & FLAG_LZ4 ? lz4Decompress(payload, rawLen) : payload;
      } catch {
        break;
      }
      if (bytes.byteLength !== rawLen) break;
      if (isWasmMagic(bytes) || !isDescMagic(bytes)) return false;
      seen++;
      pos = next;
    }
  }
  return seen > 0;
}
async function initOpfsPrewarm(engineDigest, maxBytes, withProfile) {
  if (!engineDigest || !globalThis.navigator?.storage?.getDirectory) return;
  const share = (total, least) => Math.max(least, Math.ceil(total / shardCount));
  Object.assign(bootLog, { maxBytes: share(maxBytes || MAX_OPFS_BYTES, 512 * 1024), maxEntries: share(MAX_OPFS_ENTRIES, 256) });
  Object.assign(uiLog, { maxBytes: share(MAX_UI_OPFS_BYTES, 512 * 1024), maxEntries: share(MAX_UI_OPFS_ENTRIES, 256) });
  let loaded = [];
  let migrated = false;
  try {
    const root = await navigator.storage.getDirectory();
    const [dir] = await Promise.all([root.getDirectoryHandle(DIR_NAME, { create: true }), ensureEmitter(), ensureLz4()]);
    if (offvcpuEmit && !emitter) return;
    const kind = offvcpuEmit ? "desc-v1" : "wasm";
    identity = JSON.stringify({ version: FORMAT_VERSION, engineDigest, stamp: emitter?.stamp ?? 0, shard: shardId, kind });
    const open = async (name) => (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
    bootLog.handle = await open(`cache-s${shardId}.bin`);
    uiLog.handle = await open(`ui-cache-s${shardId}.bin`);
    if (withProfile) profileHandle = await open(`profile-s${shardId}.json`);
    const meta = await open(`meta-s${shardId}.json`);
    try {
      const prevText = readText(meta);
      if (prevText === identity) {
        loaded = [...readLog(uiLog), ...readLog(bootLog)];
        if (withProfile) readProfile();
      } else {
        let oldMeta = null;
        try {
          oldMeta = prevText ? JSON.parse(prevText) : null;
        } catch {
        }
        const sameAbi = !!(oldMeta && typeof oldMeta === "object" && oldMeta.version === FORMAT_VERSION && oldMeta.shard === shardId && oldMeta.engineDigest === engineDigest && oldMeta.stamp === (emitter?.stamp ?? 0));
        const canMigrate = !!(seedMigrate && offvcpuEmit && sameAbi && (oldMeta.kind === "desc-v1" || !oldMeta.kind && peekLogsAreDescriptors([uiLog, bootLog])));
        if (canMigrate) {
          const candidates2 = [...readLog(uiLog), ...readLog(bootLog)].filter(({ rec, bytes }) => {
            if (isWasmMagic(bytes)) {
              saved.delete(rec.key);
              return false;
            }
            return true;
          });
          let probeOk = false;
          for (const { bytes } of candidates2) {
            try {
              toWasm(bytes);
              probeOk = true;
              break;
            } catch {
            }
          }
          if (probeOk) {
            migrated = true;
            loaded = candidates2;
            writeText(meta, identity);
            meta.flush();
          } else {
            saved.clear();
            for (const { handle } of [uiLog, bootLog]) {
              handle.truncate(0);
              handle.flush();
            }
            writeText(meta, identity);
            meta.flush();
          }
        } else {
          for (const { handle } of [uiLog, bootLog]) {
            handle.truncate(0);
            handle.flush();
          }
          writeText(meta, identity);
          meta.flush();
        }
      }
    } finally {
      meta.close();
    }
    if (!ports.size) throw Error("Closed meanwhile");
    opfsOn = true;
  } catch {
    closeOpfs();
    return;
  }
  const MAX_STORED_TIER = 512;
  let storedTiered = 0;
  const hasUiLog = loaded.some(({ rec }) => rec.log === uiLog);
  const slices = prewarmSlices(loaded);
  for (const { rec } of loaded) rec.uses >>= 1;
  for (const slice of slices) {
    const ui = (slice[0].rec.mask & UI_MASK) !== 0;
    const wantTier = ui && !!live?.pretier && storedTiered < MAX_STORED_TIER && (!hasUiLog || slice[0].rec.log === uiLog);
    const entries = await compileStored(slice.filter(({ rec }) => !compiled.has(rec.key)), pretierable(false) || wantTier || ui && !!live?.tfActiveTierup);
    count("opfsLoadedUnique", entries.length);
    if (migrated && entries.length) count("opfsMigrated", entries.length);
    const fns = [];
    for (const [module, list] of Map.groupBy(entries, (entry) => entry.module)) {
      const inst = prewarmModuleOffThread(module, list.map((entry) => entry.exportName));
      if (inst && wantTier) {
        const take = list.slice(0, Math.max(0, MAX_STORED_TIER - storedTiered));
        storedTiered += take.length;
        fns.push(...take.map((entry) => regionFn(inst, entry)));
      }
    }
    prewarmedItems.push(...entries);
    for (const [cpuId, port] of ports) sendStored(cpuId, port, entries);
    if (fns.length) storedTiering = storedTiering.then(() => tierStored(fns)).catch(() => {
    });
    await sleep(0);
    for (let i = 0; fgPrio && hiQueue.length + activeHi > 0 && i < PREWARM_WAIT_MS; i++) await sleep(1);
  }
}
function sendStored(cpuId, port, entries) {
  const bit = 1 << cpuId;
  const items = [];
  for (const e of entries) {
    if (!(e.rec.mask & bit) || e.bmask & bit) continue;
    if (sentBytes[cpuId] + e.bytes.byteLength > cacheBytes / 2 / shardCount) break;
    sentBytes[cpuId] += e.bytes.byteLength;
    e.bmask |= bit;
    items.push({ key: e.key, bytes: e.bytes, module: e.module, exportName: e.exportName, id: e.id });
  }
  if (!items.length) return;
  try {
    port.postMessage({ t: "prewarm-batch", items });
  } catch {
  }
}
function dripPrewarmToCpu(cpuId, port) {
  let idx = 0;
  const step = () => {
    if (ports.get(cpuId) !== port) return;
    sendStored(cpuId, port, prewarmedItems.slice(idx, idx += PREWARM_BATCH));
    if (idx < prewarmedItems.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}
function handlePortMessage(cpuId, port, data) {
  if (!data) return;
  if (data.t === "record") {
    persist(data.key, data.bytes ?? byId.get(data.id)?.bytes, cpuId, data.uses);
    return;
  }
  if (data.t !== "compile") return;
  const { slot, gen, key, bytes, hot, other, keep } = data;
  const isHi = cpuId >= 2 && cpuId <= 11;
  const fg = fgPrio ? data.fg ?? foregroundCpu(cpuId) : isHi;
  submit({ cpuId, port, slot, gen, key, bytes, hot, other, keep, isHi, fg, at: performance.now() });
}
function holdForBoot(job) {
  const id = `${job.cpuId}:${job.slot}`;
  const old = bootHeld.get(id);
  if (old) refuse2([old]);
  bootHeld.set(id, job);
  count("bgBootDeferred");
}
function submit(job) {
  const { cpuId, key, bytes, fg } = job;
  const existing = compiled.get(key);
  if (existing && bytesEqual2(existing.bytes, bytes)) {
    if (live?.dedup && !existing.module) count("dedupHits");
    answerCached(job, existing);
    return;
  }
  if (bgBootSkip && !bootSettled && cpuId >= firstBgCpu) {
    holdForBoot(job);
    return;
  }
  if (live?.dedup) {
    const twin = queued.get(key);
    if (twin && bytesEqual2(twin.bytes, bytes)) {
      count("dedupHits");
      if (twin.fg || !fg) {
        twin.waiters.push(job);
        return;
      }
    }
    job.waiters = [];
    queued.set(key, job);
  }
  if (fg) hiQueue.push(job);
  else loQueue.push(job);
  pumpQueues();
}
function settle() {
  clearTimeout(settleTimer);
  if (bootSettled) return;
  bootSettled = true;
  if (offThreadWarm) console.log(`[jit-worker s${shardId}] off-thread Liftoff prewarm: ok=${warmOk} fail=${warmFail} mode=${warmPrefer64 ? "wasm64" : "wasm32"} super=${superBatches}/${superMerged}`);
  settling = true;
  scheduleWrite(250);
  startIdleWork();
  for (const job of bootHeld.values()) submit(Object.assign(job, { at: performance.now() }));
  bootHeld.clear();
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
    seedMigrate = data.seedMigrate !== false;
    fgPrio = !!data.fgPrio;
    opfsFgDefer = !!data.opfsFgDefer;
    bgBootSkip = !!data.bgBootSkip;
    colorMod = data.colorMod || 0;
    colorUiOnly = !!data.colorUiOnly;
    colorMaxMerge = data.colorMaxMerge || 0;
    if (data.emitterStamps instanceof SharedArrayBuffer) {
      emitterStamps = new Int32Array(data.emitterStamps);
    }
    if (offvcpuEmit) void ensureEmitter();
    if (data.touchActive instanceof SharedArrayBuffer) {
      touchActiveView = new Int32Array(data.touchActive, 0, data.touchActive.byteLength >= 8 ? 2 : 1);
    }
    live = data.live || null;
    cacheBytes = data.cacheBytes || 0;
    if (data.jitLive) {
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
      void initOpfsPrewarm(data.engineDigest, data.maxBytes, data.opfsProfile);
    }
    if (bgBootSkip || data.opfsJit && data.engineDigest) settleTimer = setTimeout(settle, FALLBACK_SETTLE_MS);
    return;
  }
  if (data.t === "boot-settled") {
    settle();
    return;
  }
  if (data.t === "flush") {
    flushWrites();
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
    dripPrewarmToCpu(cpuId, data.port);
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
    flushWrites();
    closeOpfs();
    for (const p of ports.values()) p.close();
    ports.clear();
  }
};
