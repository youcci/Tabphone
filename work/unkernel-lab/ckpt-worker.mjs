// SPDX-License-Identifier: AGPL-3.0-only
// Parallel LZ4 chunk compression/decompression worker for Tabphone v5
// incremental OPFS checkpoints. Reads/writes directly on the guest
// SharedArrayBuffer without copying raw memory across threads.

import { initLz4Wasm, processCheckpointChunk, lz4Compress, lz4Decompress } from './lz4.mjs';

const CHUNK = 65536;
const BOOT_CHUNK = 128 * 1024;
const BLOB_MAGIC = 0x54505242; // 'TPRB'
const BLOB_HDR = 28;
const REC_HDR = 16;
const FLAG_LZ4 = 1;
const hashTable = new Int32Array(1 << 14);
const scratchComp = new Uint8Array(BOOT_CHUNK + 2048);

self.onmessage = async ({ data }) => {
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

    if (data.op === 'write-boot-blob') {
      // Off-thread sequential LZ4 OPFS boot-block blob builder (Tabphone v18):
      // reads read-only rootfs.img + data.img via FileReaderSync off the GPU/CPU0
      // worker thread so all 1,000-1,536 hot boot blocks persist cleanly in ~1-2s
      // with zero interactive UI latency impact.
      const { id, files, work, stamp, maxBlobBytes, blobName, lz4Url, formatVersion = 1, touchActive = null } = data;
      const touchView = touchActive instanceof SharedArrayBuffer ? new Int32Array(touchActive) : null;
      let sh = null;
      try {
        if (lz4Url && typeof fetch === 'function' && typeof WebAssembly?.compile === 'function') {
          try {
            const res = await fetch(lz4Url);
            if (res.ok) initLz4Wasm(await WebAssembly.compile(await res.arrayBuffer()));
          } catch {}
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
            if (typeof fh.createSyncAccessHandle !== 'function') {
              self.postMessage({ id, ok: false, error: 'SyncAccessHandle unavailable' });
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
          rdv.setUint32(8, (comp ? FLAG_LZ4 : 0) | ((diskId & 3) << 8), true);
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
        try { sh?.close(); } catch {}
      }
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
