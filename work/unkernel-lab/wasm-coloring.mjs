// SPDX-License-Identifier: AGPL-3.0-only
// LAB_MODULE_COLORING. V8 gives every module pages of its own, with its jump tables first and its code right after
// them. Regions that are compiled one per module thus all start at the same offset in a page, share a few sets of
// the instruction caches, and evict each other. Empty functions that nothing calls make the jump tables longer
// (16 bytes each on arm64), and so move the code. V8 compiles lazily, so they cost no machine code themselves.
//
// They go behind the module's own functions and types, so no index changes. Only the three sections that list types,
// functions and bodies get longer. Everything else, and so every instruction, is copied and need not be understood.

const MAX_DUMMIES = 64;
const WASM_HEAD = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
const EMPTY_TYPE = [0x60, 0, 0]; // () -> ()
const DUMMY_BODIES = new Uint8Array(3 * MAX_DUMMIES).map((_, i) => [2, 0, 0x0b][i % 3]); // each two bytes: no locals; end

/**
 * How many functions to add for a region, from 1 to mod. Only the key of its content decides, so that all CPUs get
 * the same module. Its low four bits are always 0 (`fingerprint` in modules.mjs), and the next two are the same for
 * all regions of a jit-worker, so its bits are mixed first (splitmix64). Else mod 64 gave each worker one count.
 */
export function dummiesFor(key, mod) {
  let x = BigInt.asUintN(64, key) >> 4n;
  x = BigInt.asUintN(64, (x ^ x >> 30n) * 0xbf58476d1ce4e5b9n);
  x = BigInt.asUintN(64, (x ^ x >> 27n) * 0x94d049bb133111ebn);
  return 1 + Number((x ^ x >> 31n) % BigInt(mod));
}

let src = null; // what is being read,
let at = 0; // and where

function refuse() {
  throw Error('Not a module this can color');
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

/** The index of () -> () among the n types here, or n without one. Knows function types of one-byte values only. */
function emptyType(n) {
  let empty = n;
  for (let i = 0; i < n; i++) {
    if (src[at++] !== 0x60) refuse();
    let values = 0;
    for (let side = 0; side < 2; side++) {
      for (let k = uleb(); k > 0; k--, values++) {
        const type = src[at++];
        if (!(type >= 0x7b && type <= 0x7f) && type !== 0x70 && type !== 0x6f) refuse();
      }
    }
    if (!values && empty === n) empty = i;
  }
  return empty;
}

function transform(count) {
  if (WASM_HEAD.some((b, i) => src[i] !== b)) refuse();
  const parts = [WASM_HEAD];
  let type = -1; // of the new functions
  let longer = 0;
  for (at = WASM_HEAD.length; at < src.length;) {
    const start = at;
    const id = src[at++];
    const stop = uleb() + at;
    if (stop > src.length) refuse();
    if (id === 1 || id === 3 || id === 10) {
      const n = uleb();
      const list = at;
      let more = count;
      let tail = DUMMY_BODIES.subarray(0, 3 * count);
      if (id === 1) {
        type = emptyType(n);
        if (at !== stop || type > 127) refuse();
        more = type === n ? 1 : 0;
        tail = more ? EMPTY_TYPE : [];
      } else if (id === 3) {
        tail = new Uint8Array(count).fill(type);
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

/**
 * The module with `dummyCount` (1 to 64) empty functions behind its own ones. It does the same as before.
 * Returns `bytes` itself for any other count, and for a module whose sections it cannot read.
 */
export function colorWasmModule(bytes, dummyCount) {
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
