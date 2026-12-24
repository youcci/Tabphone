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
function processCheckpointChunk(mem, off, len, baseH1, baseH2, hasBase, hashTable2, scratchComp2, maxOut) {
  if (isZeroChunk(mem, off, len)) {
    return { zero: true, changed: false, h1: 0, h2: 0, compressed: null };
  }
  if (hasBase) {
    const [h12, h22] = hashChunk64(mem, off, len);
    if (baseH1 === h12 && baseH2 === h22) {
      return { zero: false, changed: false, h1: h12, h2: h22, compressed: null };
    }
    const comp2 = lz4Compress(mem.subarray(off, off + len), hashTable2, scratchComp2, maxOut);
    return { zero: false, changed: true, h1: h12, h2: h22, compressed: comp2 ? comp2.slice() : null };
  }
  if (wasmInst) {
    const dstCap = (maxOut > 0 ? maxOut : lz4CompressBound(len)) + 32;
    const srcAligned = len + 15 & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + dstCap) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(mem.subarray(off, off + len), ptr);
      const hPtr = wasmInst.exports.hash_chunk_64(ptr, len) >>> 0;
      const h12 = wasmMemU32[hPtr >>> 2];
      const h22 = wasmMemU32[(hPtr >>> 2) + 1];
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_compress(ptr, len, dstPtr, dstCap, maxOut > 0 ? maxOut : 0);
      if (n >= 0) {
        return { zero: false, changed: true, h1: h12, h2: h22, compressed: wasmMemU8.slice(dstPtr, dstPtr + n) };
      }
      return { zero: false, changed: true, h1: h12, h2: h22, compressed: null };
    }
  }
  const [h1, h2] = hashChunk64(mem, off, len);
  const comp = lz4Compress(mem.subarray(off, off + len), hashTable2, scratchComp2, maxOut);
  return { zero: false, changed: true, h1, h2, compressed: comp ? comp.slice() : null };
}
function isZeroChunk(mem, off, len = 65536) {
  const words = new Int32Array(mem.buffer, mem.byteOffset + off, len >>> 2);
  let i = 0;
  for (; i + 8 <= words.length; i += 8) {
    if (words[i] | words[i + 1] | words[i + 2] | words[i + 3] | words[i + 4] | words[i + 5] | words[i + 6] | words[i + 7]) return false;
  }
  for (; i < words.length; i++) if (words[i]) return false;
  return true;
}
function hashChunk64(mem, off, len = 65536) {
  const words = new Uint32Array(mem.buffer, mem.byteOffset + off, len >>> 2);
  let h1 = 2166136261;
  let h2 = 2654435761;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    h1 = Math.imul(h1 ^ w, 16777619);
    h2 = Math.imul(h2 ^ w >>> 11 ^ w, 2246822507);
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 16;
  if ((h1 | h2) === 0) h1 = 1;
  return [h1 >>> 0, h2 >>> 0];
}
function lz4CompressBound(len) {
  return len + Math.floor(len / 255) + 16;
}
function lz4Compress(src, hashTable2 = null, outBuf = null, maxOut = 0) {
  const srcLen = src.byteLength;
  if (srcLen === 0) return new Uint8Array(0);
  const limit = maxOut > 0 ? maxOut : lz4CompressBound(srcLen);
  if (wasmInst && srcLen <= 16 * 1024 * 1024) {
    const dstCap = limit + 32;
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
  const dst = outBuf && outBuf.byteLength >= limit + 32 ? outBuf : new Uint8Array(limit + 32);
  const table = hashTable2 && hashTable2.length === HASH_SIZE ? hashTable2 : new Int32Array(HASH_SIZE);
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
      if (d + needed > limit) return null;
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
  if (d + lastNeeded > limit) return null;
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

// ckpt-worker.mjs
var CHUNK = 65536;
var BOOT_CHUNK = 128 * 1024;
var BLOB_MAGIC = 1414550082;
var BLOB_HDR = 28;
var REC_HDR = 16;
var FLAG_LZ4 = 1;
var hashTable = new Int32Array(1 << 14);
var scratchComp = new Uint8Array(BOOT_CHUNK + 2048);
self.onmessage = async ({ data }) => {
  if (!data) return;
  try {
    if (data.op === "init-wasm") {
      initLz4Wasm(data.module);
      return;
    }
    if (data.op === "compress") {
      const { id, sab, byteOffset = 0, startChunk, endChunk, baseHashes } = data;
      const mem = new Uint8Array(sab, byteOffset);
      const count = endChunk - startChunk;
      const newHashes = new Uint32Array(count * 2);
      const zeroed = [];
      const records = [];
      let totalPacked = 0;
      let nonZeroCount = 0;
      let changedCount = 0;
      for (let i = 0; i < count; i++) {
        const c = startChunk + i;
        const off = c * CHUNK;
        const bh1 = baseHashes ? baseHashes[i * 2] : 0;
        const bh2 = baseHashes ? baseHashes[i * 2 + 1] : 0;
        const res = processCheckpointChunk(
          mem,
          off,
          CHUNK,
          bh1,
          bh2,
          !!baseHashes,
          hashTable,
          scratchComp,
          CHUNK - 64
        );
        if (res.zero) {
          if (baseHashes && (bh1 | bh2) !== 0) {
            zeroed.push(c);
          }
          continue;
        }
        nonZeroCount++;
        newHashes[i * 2] = res.h1;
        newHashes[i * 2 + 1] = res.h2;
        if (!res.changed) continue;
        changedCount++;
        if (res.compressed) {
          records.push({ c, flags: FLAG_LZ4, bytes: res.compressed });
          totalPacked += 12 + res.compressed.byteLength;
        } else {
          const slice = mem.subarray(off, off + CHUNK);
          records.push({ c, flags: 0, bytes: slice.slice() });
          totalPacked += 12 + CHUNK;
        }
      }
      const packed = new Uint8Array(totalPacked);
      const dv = new DataView(packed.buffer);
      let pos = 0;
      for (const r of records) {
        dv.setUint32(pos, r.c, true);
        dv.setUint32(pos + 4, r.flags, true);
        dv.setUint32(pos + 8, r.bytes.byteLength, true);
        packed.set(r.bytes, pos + 12);
        pos += 12 + r.bytes.byteLength;
      }
      self.postMessage(
        { id, ok: true, startChunk, packed, newHashes, zeroed, nonZeroCount, changedCount },
        [packed.buffer, newHashes.buffer]
      );
      return;
    }
    if (data.op === "decompress") {
      const { id, sab, byteOffset = 0, packed } = data;
      const mem = new Uint8Array(sab, byteOffset);
      const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
      const restored = [];
      let pos = 0;
      while (pos + 12 <= packed.byteLength) {
        const c = dv.getUint32(pos, true);
        const flags = dv.getUint32(pos + 4, true);
        const len = dv.getUint32(pos + 8, true);
        pos += 12;
        if (pos + len > packed.byteLength) throw Error("Truncated compressed checkpoint chunk");
        const dst = mem.subarray(c * CHUNK, c * CHUNK + CHUNK);
        if (flags & FLAG_LZ4) {
          lz4Decompress(packed.subarray(pos, pos + len), CHUNK, dst);
        } else {
          if (len !== CHUNK) throw Error("Invalid raw checkpoint chunk length");
          dst.set(packed.subarray(pos, pos + len));
        }
        restored.push(c);
        pos += len;
      }
      self.postMessage({ id, ok: true, restored });
      return;
    }
    if (data.op === "compress-disks") {
      const { id, items } = data;
      const records = [];
      let totalPacked = 0;
      for (const item of items) {
        const bytes = item.bytes;
        const rawLen = bytes.byteLength;
        const comp = rawLen >= 64 ? lz4Compress(bytes, hashTable, scratchComp, rawLen - 16) : null;
        const payload = comp ? comp.slice() : bytes;
        records.push({
          diskId: item.diskId,
          rawLen,
          pageIdx: item.pageIdx,
          flags: comp ? FLAG_LZ4 : 0,
          payload
        });
        totalPacked += 24 + payload.byteLength;
      }
      const packed = new Uint8Array(totalPacked);
      const dv = new DataView(packed.buffer);
      let pos = 0;
      for (const r of records) {
        dv.setUint32(pos, r.diskId, true);
        dv.setUint32(pos + 4, r.rawLen, true);
        dv.setFloat64(pos + 8, r.pageIdx, true);
        dv.setUint32(pos + 16, r.flags, true);
        dv.setUint32(pos + 20, r.payload.byteLength, true);
        packed.set(r.payload, pos + 24);
        pos += 24 + r.payload.byteLength;
      }
      self.postMessage({ id, ok: true, packed, count: records.length }, [packed.buffer]);
      return;
    }
    if (data.op === "decompress-disks") {
      const { id, packed } = data;
      const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
      const metas = [];
      let pos = 0;
      let totalRaw = 0;
      while (pos + 24 <= packed.byteLength) {
        const diskId = dv.getUint32(pos, true);
        const rawLen = dv.getUint32(pos + 4, true);
        const pageIdx = dv.getFloat64(pos + 8, true);
        const flags = dv.getUint32(pos + 16, true);
        const compLen = dv.getUint32(pos + 20, true);
        pos += 24;
        if (rawLen > 4096 || compLen > 4096 + 64 || pos + compLen > packed.byteLength) {
          throw Error("Invalid saved disk overlay record");
        }
        metas.push({ diskId, pageIdx, rawLen, flags, compOff: pos, compLen, rawOff: totalRaw });
        totalRaw += rawLen;
        pos += compLen;
      }
      const rawOut = new Uint8Array(totalRaw);
      for (const m of metas) {
        const src = packed.subarray(m.compOff, m.compOff + m.compLen);
        const dst = rawOut.subarray(m.rawOff, m.rawOff + m.rawLen);
        if (m.flags & FLAG_LZ4) {
          lz4Decompress(src, m.rawLen, dst);
        } else {
          dst.set(src);
        }
      }
      const entries = metas.map((m) => ({
        diskId: m.diskId,
        pageIdx: m.pageIdx,
        off: m.rawOff,
        len: m.rawLen
      }));
      self.postMessage({ id, ok: true, rawOut, entries }, [rawOut.buffer]);
      return;
    }
    if (data.op === "compress-blobs") {
      const { id, items } = data;
      const results = [];
      const transfer = [];
      for (const item of items) {
        const blob = item.bytes;
        const rawLen = blob.byteLength;
        if (rawLen === 0) {
          results.push({ idx: item.idx, payload: new Uint8Array(0), rawLen: 0, flags: 0 });
          continue;
        }
        const comp = rawLen >= 64 && rawLen <= 16 * 1024 * 1024 ? lz4Compress(blob, hashTable, null, rawLen - 32) : null;
        const payload = comp ? comp.slice() : blob;
        results.push({ idx: item.idx, payload, rawLen, flags: comp ? FLAG_LZ4 : 0 });
        if (payload.byteLength > 0) transfer.push(payload.buffer);
      }
      self.postMessage({ id, ok: true, results }, transfer);
      return;
    }
    if (data.op === "write-boot-blob") {
      const { id, files, work, stamp, maxBlobBytes, blobName, lz4Url, formatVersion = 1, touchActive = null } = data;
      const touchView = touchActive instanceof SharedArrayBuffer ? new Int32Array(touchActive) : null;
      let sh = null;
      try {
        if (lz4Url && typeof fetch === "function" && typeof WebAssembly?.compile === "function") {
          try {
            const res = await fetch(lz4Url);
            if (res.ok) initLz4Wasm(await WebAssembly.compile(await res.arrayBuffer()));
          } catch {
          }
        }
        const root = await navigator.storage.getDirectory();
        const reader = new FileReaderSync();
        const hdr = new Uint8Array(BLOB_HDR);
        const hdv = new DataView(hdr.buffer);
        hdv.setUint32(0, BLOB_MAGIC, true);
        hdv.setUint32(4, formatVersion >>> 0, true);
        hdv.setUint32(8, stamp.rootSize >>> 0, true);
        hdv.setUint32(12, Math.floor(stamp.rootSize / 4294967296) >>> 0, true);
        hdv.setUint32(16, 0, true);
        hdv.setUint32(20, stamp.dataSize >>> 0, true);
        hdv.setUint32(24, Math.floor(stamp.dataSize / 4294967296) >>> 0, true);
        const recHdr = new Uint8Array(REC_HDR);
        const rdv = new DataView(recHdr.buffer);
        let writtenCount = 0;
        let writePos = 0;
        let sliceCount = 0;
        for (const [diskId, idx] of work) {
          if (touchView && Atomics.load(touchView, 0) !== 0) {
            while (Atomics.load(touchView, 0) !== 0) {
              await new Promise((r) => setTimeout(r, 250));
            }
          }
          const file = files?.[diskId];
          if (!file) continue;
          const off = idx * BOOT_CHUNK;
          if (off >= file.size) continue;
          const rawLen = Math.min(BOOT_CHUNK, file.size - off);
          const bytes = new Uint8Array(reader.readAsArrayBuffer(file.slice(off, off + rawLen)));
          if (!bytes.byteLength || bytes.byteLength > BOOT_CHUNK) continue;
          const comp = bytes.byteLength >= 256 ? lz4Compress(bytes, hashTable, scratchComp, bytes.byteLength - 64) : null;
          const payload = comp || bytes;
          const recLen = REC_HDR + payload.byteLength;
          if (!sh) {
            const fh = await root.getFileHandle(blobName, { create: true });
            if (typeof fh.createSyncAccessHandle !== "function") {
              self.postMessage({ id, ok: false, error: "SyncAccessHandle unavailable" });
              return;
            }
            sh = await fh.createSyncAccessHandle();
            sh.truncate(0);
            sh.write(hdr, { at: 0 });
            writePos = BLOB_HDR;
          }
          if (writePos + recLen > maxBlobBytes) break;
          rdv.setUint32(0, idx >>> 0, true);
          rdv.setUint32(4, bytes.byteLength >>> 0, true);
          rdv.setUint32(8, (comp ? FLAG_LZ4 : 0) | (diskId & 3) << 8, true);
          rdv.setUint32(12, payload.byteLength >>> 0, true);
          sh.write(recHdr, { at: writePos });
          sh.write(payload, { at: writePos + REC_HDR });
          writePos += recLen;
          writtenCount++;
          if ((writtenCount & 63) === 0) {
            hdv.setUint32(16, writtenCount >>> 0, true);
            sh.write(hdr, { at: 0 });
          }
          sliceCount++;
          if (sliceCount >= 32) {
            sliceCount = 0;
            await new Promise((r) => setTimeout(r, 12));
          }
        }
        if (sh && writtenCount > 0) {
          if (touchView && Atomics.load(touchView, 0) !== 0) {
            while (Atomics.load(touchView, 0) !== 0) {
              await new Promise((r) => setTimeout(r, 250));
            }
          }
          hdv.setUint32(16, writtenCount >>> 0, true);
          sh.write(hdr, { at: 0 });
          sh.flush();
        }
        self.postMessage({ id, ok: writtenCount > 0, writtenCount, blobBytes: writePos });
      } finally {
        try {
          sh?.close();
        } catch {
        }
      }
      return;
    }
    if (data.op === "decompress-blobs") {
      const { id, items } = data;
      const results = [];
      const transfer = [];
      for (const item of items) {
        if (item.rawLen === 0) {
          results.push({ idx: item.idx, bytes: new Uint8Array(0) });
          continue;
        }
        const bytes = item.flags & FLAG_LZ4 ? lz4Decompress(item.buf, item.rawLen) : item.buf;
        results.push({ idx: item.idx, bytes });
        if (bytes.byteLength > 0) transfer.push(bytes.buffer);
      }
      self.postMessage({ id, ok: true, results }, transfer);
      return;
    }
  } catch (err) {
    self.postMessage({ id: data.id, ok: false, error: err?.message || String(err) });
  }
};
