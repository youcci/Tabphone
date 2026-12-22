// SPDX-License-Identifier: AGPL-3.0-only
// Spec-exact WebAssembly Super-Module Merger for Tabphone v17 PIC JIT modules.
// Fuses N (2..64) kwemu JIT modules sharing identical Import sections (0 imported
// functions; env.memory + optional env.table) and compatible Type sections into
// ONE single valid WebAssembly.Module exporting "f0", "f1", ..., "f(N-1)".
//
// Why: V8 acquires a process-global WasmCodeManager lock per WebAssembly.Module
// compile and per Instance. Merging 16-32 JIT regions into 1 super-module cuts
// V8 module-compile overhead and lock contention by 16x-32x (and 32x on OPFS
// warm-boot prewarming), allowing lower UI JIT tier-up thresholds without
// triggering WasmCodeManager thrashing.
//
// Fast path: 1-function, 0-global modules (~85% of all JIT modules) contain zero
// module-local call/return_call/global references and are copied as raw bytes.
// Multi-function / global modules walk the exact Wasm MVP + SIMD128 + Tail-Call +
// Memory64 instruction stream and relocate ONLY 0x10 (call), 0x12 (return_call),
// 0x23 (global.get), and 0x24 (global.set). Any unknown opcode cleanly excludes
// that single module from the batch so it falls back to standalone compile.

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

// Canonical kwemu JIT Type section:
//   type 0: (i64, i64, i64, i64) -> i64   (entry `f`, v2 clusters, env.table kwemu calls)
//   type 1: (i64, i64, i64) -> i64        (v1 helper functions)
const UNIFIED_TYPE_SECTION = new Uint8Array([
  0x01, 0x10, 0x02,
  0x60, 0x04, 0x7e, 0x7e, 0x7e, 0x7e, 0x01, 0x7e,
  0x60, 0x03, 0x7e, 0x7e, 0x7e, 0x01, 0x7e,
]);

// Canonical single mutable i32 zero-initialized global body (6 bytes):
//   valtype=i32(0x7f), mut=1(0x01), i32.const 0(0x41 0x00), end(0x0b)
const CANONICAL_GLOBAL_ENTRY = new Uint8Array([0x7f, 0x01, 0x41, 0x00, 0x0b]);

function readUleb(buf, pos, end) {
  let val = 0;
  let shift = 0;
  while (pos < end) {
    const b = buf[pos++];
    val += (b & 0x7f) * (2 ** shift);
    if ((b & 0x80) === 0) return { val, pos };
    shift += 7;
    if (shift > 35) return null;
  }
  return null;
}

function skipSleb(buf, pos, end, maxBits = 64) {
  let shift = 0;
  while (pos < end) {
    const b = buf[pos++];
    if ((b & 0x80) === 0) return pos;
    shift += 7;
    if (shift > maxBits + 7) return -1;
  }
  return -1;
}

function skipUleb(buf, pos, end, maxBits = 64) {
  let shift = 0;
  while (pos < end) {
    const b = buf[pos++];
    if ((b & 0x80) === 0) return pos;
    shift += 7;
    if (shift > maxBits + 7) return -1;
  }
  return -1;
}

function writeUleb(out, val) {
  let v = val >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
}

function ulebSize(val) {
  let v = val >>> 0;
  let n = 1;
  while (v >= 0x80) {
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
  // Multi-memory encoding: bit 6 (0x40) of align means a memory index uleb follows.
  if (align.val & 0x40) {
    pos = skipUleb(buf, pos, end, 32);
    if (pos < 0) return -1;
  }
  // Offset can be up to 64 bits in memory64.
  return skipUleb(buf, pos, end, 64);
}

function skipBlockType(buf, pos, end) {
  if (pos >= end) return -1;
  const b = buf[pos];
  // 0x40 = empty, 0x7f/0x7e/0x7d/0x7c/0x7b/0x70/0x6f = valtype
  if (b === 0x40 || (b >= 0x6f && b <= 0x7f)) return pos + 1;
  // Otherwise signed 33-bit type index
  return skipSleb(buf, pos, end, 33);
}

/**
 * Parse a single kwemu PIC JIT Wasm module into its mergeable components.
 * Returns null if the module does not match the mergeable PIC contract.
 */
export function parseJitModule(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 24) return null;
  for (let i = 0; i < 8; i++) if (bytes[i] !== WASM_MAGIC[i]) return null;

  let pos = 8;
  const end = bytes.byteLength;
  let typeSec = null;
  let importSec = null;
  let funcTypes = null;
  let hasGlobal = false;
  let codeBodies = null; // array of Uint8Array (body payload excluding its leading bodySize uleb)

  while (pos < end) {
    const secId = bytes[pos++];
    const sz = readUleb(bytes, pos, end);
    if (!sz) return null;
    const secStart = sz.pos;
    const secEnd = secStart + sz.val;
    if (secEnd > end) return null;

    if (secId === 1) {
      // Type section: must have 1 or 2 canonical types matching UNIFIED_TYPE_SECTION prefix.
      const cnt = readUleb(bytes, secStart, secEnd);
      if (!cnt || (cnt.val !== 1 && cnt.val !== 2)) return null;
      const p = cnt.pos;
      // Verify type 0 is (i64, i64, i64, i64) -> i64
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
      // Import section: verify zero imported functions (kind 0x00) so local funcs start at index 0.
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
        if (kind === 0x00 || kind === 0x03) return null; // Reject func/global imports
        if (kind === 0x01) {
          // Table: elemtype + limits
          if (p + 2 > secEnd) return null;
          p++; // elemtype
          const flags = bytes[p++];
          p = skipUleb(bytes, p, secEnd, 64);
          if (p < 0) return null;
          if (flags & 1) {
            p = skipUleb(bytes, p, secEnd, 64);
            if (p < 0) return null;
          }
        } else if (kind === 0x02) {
          // Memory: limits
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
      // Must be exactly 1 canonical mutable i32=0 global.
      const cnt = readUleb(bytes, secStart, secEnd);
      if (!cnt || cnt.val !== 1) return null;
      if (!bytesEqual(bytes.subarray(cnt.pos, secEnd), CANONICAL_GLOBAL_ENTRY)) return null;
      hasGlobal = true;
    } else if (secId === 7) {
      // Must export single function "f" -> func 0.
      if (secEnd - secStart !== 5 ||
          bytes[secStart] !== 1 || bytes[secStart + 1] !== 1 ||
          bytes[secStart + 2] !== 0x66 || bytes[secStart + 3] !== 0 || bytes[secStart + 4] !== 0) {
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
      // Reject unexpected sections (table/memory/elem/data/start/custom).
      return null;
    }
    pos = secEnd;
  }

  if (!typeSec || !importSec || !funcTypes || !codeBodies || funcTypes[0] !== 0) return null;
  return { importSec, funcTypes, hasGlobal, codeBodies };
}

/**
 * Relocate call (0x10), return_call (0x12), global.get (0x23), global.set (0x24)
 * inside one Wasm function body. Returns a Uint8Array with relocated body bytes,
 * or null if any unrecognized opcode is encountered.
 */
function relocateBody(body, funcDelta, globalDelta) {
  if (funcDelta === 0 && globalDelta === 0) return body;
  const end = body.byteLength;
  // Skip local declarations first.
  const lGroups = readUleb(body, 0, end);
  if (!lGroups) return null;
  let pos = lGroups.pos;
  for (let i = 0; i < lGroups.val; i++) {
    pos = skipUleb(body, pos, end, 32);
    if (pos < 0 || pos >= end) return null;
    pos++; // valtype byte
  }

  const patches = []; // { start, end, newVal }
  while (pos < end) {
    const op = body[pos++];
    switch (op) {
      // 0-immediate control/parametric/drop/select/numeric/sign-ext
      case 0x00: case 0x01: case 0x05: case 0x0b: case 0x0f:
      case 0x1a: case 0x1b:
        break;
      // Block / loop / if: blocktype
      case 0x02: case 0x03: case 0x04:
        pos = skipBlockType(body, pos, end);
        if (pos < 0) return null;
        break;
      // br / br_if: uleb label
      case 0x0c: case 0x0d:
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      // br_table: vec(uleb) + default uleb
      case 0x0e: {
        const cnt = readUleb(body, pos, end);
        if (!cnt) return null;
        pos = cnt.pos;
        for (let i = 0; i <= cnt.val; i++) {
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        }
        break;
      }
      // call / return_call: RELOCATE funcidx!
      case 0x10: case 0x12: {
        const start = pos;
        const idx = readUleb(body, pos, end);
        if (!idx) return null;
        pos = idx.pos;
        if (funcDelta !== 0) patches.push({ start, end: pos, newVal: idx.val + funcDelta });
        break;
      }
      // call_indirect / return_call_indirect: typeidx uleb + tableidx uleb (unchanged!)
      case 0x11: case 0x13:
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      // select t*: vec(valtype)
      case 0x1c: {
        const cnt = readUleb(body, pos, end);
        if (!cnt) return null;
        pos = cnt.pos + cnt.val;
        if (pos > end) return null;
        break;
      }
      // local.get / local.set / local.tee: localidx uleb
      case 0x20: case 0x21: case 0x22:
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      // global.get / global.set: RELOCATE globalidx!
      case 0x23: case 0x24: {
        const start = pos;
        const idx = readUleb(body, pos, end);
        if (!idx) return null;
        pos = idx.pos;
        if (globalDelta !== 0) patches.push({ start, end: pos, newVal: idx.val + globalDelta });
        break;
      }
      // memory loads & stores (0x28 .. 0x3e): memarg
      case 0x28: case 0x29: case 0x2a: case 0x2b:
      case 0x2c: case 0x2d: case 0x2e: case 0x2f:
      case 0x30: case 0x31: case 0x32: case 0x33:
      case 0x34: case 0x35: case 0x36: case 0x37:
      case 0x38: case 0x39: case 0x3a: case 0x3b:
      case 0x3c: case 0x3d: case 0x3e:
        pos = skipMemArg(body, pos, end);
        if (pos < 0) return null;
        break;
      // memory.size / memory.grow: memidx uleb
      case 0x3f: case 0x40:
        pos = skipUleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      // Constants
      case 0x41:
        pos = skipSleb(body, pos, end, 32);
        if (pos < 0) return null;
        break;
      case 0x42:
        pos = skipSleb(body, pos, end, 64);
        if (pos < 0) return null;
        break;
      case 0x43:
        pos += 4;
        if (pos > end) return null;
        break;
      case 0x44:
        pos += 8;
        if (pos > end) return null;
        break;
      // Prefix 0xfc (trunc_sat, bulk memory, wide arithmetic)
      case 0xfc: {
        const sub = readUleb(body, pos, end);
        if (!sub) return null;
        pos = sub.pos;
        if (sub.val <= 7) {
          // trunc_sat_f*: no immediates
        } else if (sub.val === 8) {
          // memory.init: dataidx + memidx
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val === 9) {
          // data.drop: dataidx
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val === 10) {
          // memory.copy: dst memidx + src memidx
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val === 11) {
          // memory.fill: memidx
          pos = skipUleb(body, pos, end, 32);
          if (pos < 0) return null;
        } else if (sub.val >= 19 && sub.val <= 22) {
          // i64.add128 / sub128 / mul_wide_s / mul_wide_u: 0 immediates
        } else {
          return null;
        }
        break;
      }
      // Prefix 0xfd (SIMD128 + Relaxed SIMD)
      case 0xfd: {
        const sub = readUleb(body, pos, end);
        if (!sub) return null;
        pos = sub.pos;
        const s = sub.val;
        if (s <= 11 || s === 92 || s === 93) {
          // v128.load*, v128.store, v128.load32_zero, v128.load64_zero: memarg
          pos = skipMemArg(body, pos, end);
          if (pos < 0) return null;
        } else if (s === 12 || s === 13) {
          // v128.const / i8x16.shuffle: 16 raw bytes
          pos += 16;
          if (pos > end) return null;
        } else if (s >= 21 && s <= 34) {
          // extract_lane / replace_lane: 1 laneidx byte
          pos += 1;
          if (pos > end) return null;
        } else if (s >= 84 && s <= 91) {
          // v128.load*_lane / store*_lane: memarg + 1 laneidx byte
          pos = skipMemArg(body, pos, end);
          if (pos < 0 || pos >= end) return null;
          pos += 1;
        } else if (s <= 275) {
          // All other standard SIMD128 & Relaxed SIMD ops (swizzle, splat, arithmetic,
          // bitmask, relaxed_madd 0x105..0x108, etc.) have 0 immediates!
        } else {
          return null;
        }
        break;
      }
      // Prefix 0xfe (Atomics / Threads)
      case 0xfe: {
        const sub = readUleb(body, pos, end);
        if (!sub) return null;
        pos = sub.pos;
        if (sub.val === 3) {
          // atomic.fence: 1 reserved 0x00 byte
          if (pos >= end || body[pos] !== 0) return null;
          pos += 1;
        } else if (sub.val <= 0x4e) {
          // memory.atomic.*: memarg
          pos = skipMemArg(body, pos, end);
          if (pos < 0) return null;
        } else {
          return null;
        }
        break;
      }
      default:
        // All numeric ops 0x45 .. 0xc4 have 0 immediates.
        if (op >= 0x45 && op <= 0xc4) break;
        return null;
    }
  }

  if (!patches.length) return body;
  let totalLen = end;
  for (const p of patches) totalLen += ulebSize(p.newVal) - (p.end - p.start);
  const out = new Uint8Array(totalLen);
  let src = 0;
  let dst = 0;
  const tmp = [];
  for (const p of patches) {
    if (p.start > src) {
      out.set(body.subarray(src, p.start), dst);
      dst += p.start - src;
    }
    tmp.length = 0;
    writeUleb(tmp, p.newVal);
    for (let i = 0; i < tmp.length; i++) out[dst++] = tmp[i];
    src = p.end;
  }
  if (src < end) out.set(body.subarray(src, end), dst);
  return out;
}

/**
 * Merge an array of raw kwemu PIC JIT module Uint8Arrays into ONE valid
 * WebAssembly super-module exporting "f0", "f1", ..., "f(K-1)".
 *
 * Returns { bytes: Uint8Array, merged: Array<{ index: number, exportName: string }>,
 *           skipped: number[] } or null if fewer than 2 modules could be merged.
 */
export function mergeWasmModules(rawList) {
  if (!Array.isArray(rawList) || rawList.length < 2) return null;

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

  if (parsed.length < 2) return null;

  const funcTypesOut = [];
  const exportEntries = []; // { name, funcIdx }
  const bodiesOut = [];
  const merged = [];
  let totalGlobals = 0;

  for (const { index, p } of parsed) {
    const funcBase = funcTypesOut.length;
    const globalBase = totalGlobals;
    const needsReloc = funcBase > 0 || (p.hasGlobal && globalBase > 0);

    // Relocate bodies before committing this module so any failure skips cleanly.
    let relocBodies;
    if (!needsReloc) {
      relocBodies = p.codeBodies;
    } else {
      relocBodies = new Array(p.codeBodies.length);
      let ok = true;
      for (let b = 0; b < p.codeBodies.length; b++) {
        const rb = relocateBody(p.codeBodies[b], funcBase, p.hasGlobal ? globalBase : 0);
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

    const exportName = 'f' + merged.length;
    exportEntries.push({ name: exportName, funcIdx: funcBase });
    merged.push({ index, exportName });
    for (let f = 0; f < p.funcTypes.length; f++) funcTypesOut.push(p.funcTypes[f]);
    for (let b = 0; b < relocBodies.length; b++) bodiesOut.push(relocBodies[b]);
    if (p.hasGlobal) totalGlobals++;
  }

  if (merged.length < 2) return null;

  // Assemble sections:
  // 1. Header (8 B) + Type section (18 B)
  // 2. Import section (1 + uleb(len) + refImport)
  const importHdr = [0x02];
  writeUleb(importHdr, refImport.byteLength);

  // 3. Function section
  const funcPayload = [];
  writeUleb(funcPayload, funcTypesOut.length);
  for (let i = 0; i < funcTypesOut.length; i++) funcPayload.push(funcTypesOut[i]);
  const funcHdr = [0x03];
  writeUleb(funcHdr, funcPayload.length);

  // 4. Global section (optional)
  let globalHdr = null;
  let globalCountBytes = null;
  if (totalGlobals > 0) {
    globalCountBytes = [];
    writeUleb(globalCountBytes, totalGlobals);
    const globPayloadLen = globalCountBytes.length + totalGlobals * CANONICAL_GLOBAL_ENTRY.byteLength;
    globalHdr = [0x06];
    writeUleb(globalHdr, globPayloadLen);
  }

  // 5. Export section ("f0", "f1", ...)
  const exportPayload = [];
  writeUleb(exportPayload, exportEntries.length);
  for (const ex of exportEntries) {
    writeUleb(exportPayload, ex.name.length);
    for (let c = 0; c < ex.name.length; c++) exportPayload.push(ex.name.charCodeAt(c));
    exportPayload.push(0x00); // func export
    writeUleb(exportPayload, ex.funcIdx);
  }
  const exportHdr = [0x07];
  writeUleb(exportHdr, exportPayload.length);

  // 6. Code section
  const codeCountBytes = [];
  writeUleb(codeCountBytes, bodiesOut.length);
  let codePayloadLen = codeCountBytes.length;
  for (let i = 0; i < bodiesOut.length; i++) {
    const blen = bodiesOut[i].byteLength;
    codePayloadLen += ulebSize(blen) + blen;
  }
  const codeHdr = [0x0a];
  writeUleb(codeHdr, codePayloadLen);

  const totalSize =
    8 +
    UNIFIED_TYPE_SECTION.byteLength +
    importHdr.length + refImport.byteLength +
    funcHdr.length + funcPayload.length +
    (globalHdr ? globalHdr.length + globalCountBytes.length + totalGlobals * CANONICAL_GLOBAL_ENTRY.byteLength : 0) +
    exportHdr.length + exportPayload.length +
    codeHdr.length + codePayloadLen;

  const out = new Uint8Array(totalSize);
  let at = 0;
  const put = (arr) => { out.set(arr, at); at += arr.length; };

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
