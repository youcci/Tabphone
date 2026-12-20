// SPDX-License-Identifier: AGPL-3.0-only
// Parallel LZ4 chunk compression/decompression worker for Tabphone v5
// incremental OPFS checkpoints. Reads/writes directly on the guest
// SharedArrayBuffer without copying raw memory across threads.

import { initLz4Wasm, processCheckpointChunk, lz4Compress, lz4Decompress } from './lz4.mjs';

const CHUNK = 65536;
const FLAG_LZ4 = 1;
const hashTable = new Int32Array(1 << 14);
const scratchComp = new Uint8Array(CHUNK + 256);

self.onmessage = ({ data }) => {
  if (!data) return;
  try {
    if (data.op === 'init-wasm') {
      initLz4Wasm(data.module);
      return;
    }
    if (data.op === 'compress') {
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
          mem, off, CHUNK, bh1, bh2, !!baseHashes, hashTable, scratchComp, CHUNK - 64,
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
        [packed.buffer, newHashes.buffer],
      );
      return;
    }

    if (data.op === 'decompress') {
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
        if (pos + len > packed.byteLength) throw Error('Truncated compressed checkpoint chunk');
        const dst = mem.subarray(c * CHUNK, c * CHUNK + CHUNK);
        if (flags & FLAG_LZ4) {
          lz4Decompress(packed.subarray(pos, pos + len), CHUNK, dst);
        } else {
          if (len !== CHUNK) throw Error('Invalid raw checkpoint chunk length');
          dst.set(packed.subarray(pos, pos + len));
        }
        restored.push(c);
        pos += len;
      }
      self.postMessage({ id, ok: true, restored });
      return;
    }

    if (data.op === 'compress-disks') {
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
          payload,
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

    if (data.op === 'decompress-disks') {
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
          throw Error('Invalid saved disk overlay record');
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
        len: m.rawLen,
      }));
      self.postMessage({ id, ok: true, rawOut, entries }, [rawOut.buffer]);
      return;
    }

    if (data.op === 'compress-blobs') {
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
        const comp = rawLen >= 64 && rawLen <= 16 * 1024 * 1024
          ? lz4Compress(blob, hashTable, null, rawLen - 32)
          : null;
        const payload = comp ? comp.slice() : blob;
        results.push({ idx: item.idx, payload, rawLen, flags: comp ? FLAG_LZ4 : 0 });
        if (payload.byteLength > 0) transfer.push(payload.buffer);
      }
      self.postMessage({ id, ok: true, results }, transfer);
      return;
    }

    if (data.op === 'decompress-blobs') {
      const { id, items } = data;
      const results = [];
      const transfer = [];
      for (const item of items) {
        if (item.rawLen === 0) {
          results.push({ idx: item.idx, bytes: new Uint8Array(0) });
          continue;
        }
        const bytes = (item.flags & FLAG_LZ4)
          ? lz4Decompress(item.buf, item.rawLen)
          : item.buf;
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
