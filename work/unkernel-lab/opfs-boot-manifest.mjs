// SPDX-License-Identifier: AGPL-3.0-only
// Persistent OPFS boot disk read-ahead manifest + LZ4-compressed read-only
// rootfs.img hot boot-block blob for Tabphone v11.
// 1. Records up to 1,536 unique 128 KiB (diskId, chunkIndex) blocks (192 MiB)
//    read during cold boot and prefetches them across the I/O worker pool.
// 2. After boot settles while idle, writes an optional LZ4-compressed sequential
//    blob of the hot read-only rootfs.img (diskId=1) 128 KiB chunks into OPFS
//    (capped at 96 MiB compressed) and streams them directly into disks.cache
//    on repeat boots (~150 ms) without touching or mutating rootfs.img.
// Strictly validated by rootfs.img + data.img size and mtime.

import { initLz4Wasm, lz4Compress, lz4Decompress } from './lz4.mjs';
import { shared as modShared } from './modules.mjs';

const FILE_NAME = 'tabphone-v8-boot-manifest.json';
const BLOB_NAME = 'tabphone-v11-rootfs-boot.bin';
const FORMAT_VERSION = 1;
const BLOB_MAGIC = 0x54505242; // 'TPRB'
const BLOB_HDR = 28; // [magic, version, rootSizeLo, rootSizeHi, count, dataSizeLo, dataSizeHi]
const REC_HDR = 16;  // [chunkIdx, rawLen, flags, compLen]
const FLAG_LZ4 = 1;
const CHUNK_BYTES = 128 * 1024;
const DEFAULT_MAX_CHUNKS = 1536; // 1536 * 128 KiB = 192 MiB hot boot working set
const DEFAULT_MAX_BLOB_BYTES = 96 * 1024 * 1024;
const READ_WIN = 16 * 1024 * 1024;

const enc = new TextEncoder();

async function getRootDir(opfsRoot) {
  if (opfsRoot) return opfsRoot;
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  return navigator.storage.getDirectory();
}

function stampsEqual(a, b) {
  return !!(
    a && b &&
    a.rootSize === b.rootSize &&
    a.rootMtime === b.rootMtime &&
    a.dataSize === b.dataSize &&
    a.dataMtime === b.dataMtime
  );
}

let lz4Ready = false;
let lz4Promise = null;
async function ensureLz4(lz4Mod) {
  if (lz4Ready) return true;
  if (lz4Mod) {
    lz4Ready = initLz4Wasm(lz4Mod);
    return lz4Ready;
  }
  if (!lz4Promise) {
    lz4Promise = (async () => {
      if (typeof fetch !== 'function' || typeof WebAssembly?.compile !== 'function') return false;
      try {
        const res = await fetch(new URL('./lz4', import.meta.url));
        if (!res.ok) return false;
        const mod = await WebAssembly.compile(await res.arrayBuffer());
        lz4Ready = initLz4Wasm(mod);
        return lz4Ready;
      } catch {
        return false;
      }
    })();
  }
  return lz4Promise;
}

export async function clearOpfsBootManifest(opfsRoot = null) {
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return false;
    await root.removeEntry(FILE_NAME).catch(() => {});
    await root.removeEntry(BLOB_NAME).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export async function openOpfsBootManifest({
  stamp,
  opfsRoot = null,
  maxChunks = DEFAULT_MAX_CHUNKS,
  maxBlobBytes = DEFAULT_MAX_BLOB_BYTES,
  lz4Module = null,
} = {}) {
  if (!stamp || !stamp.rootSize || !stamp.dataSize) return null;
  const root = await getRootDir(opfsRoot);
  if (!root) return null;

  let loadedChunks = [];
  let hasValidSaved = false;
  let blobStampMatch = false;
  try {
    const fh = await root.getFileHandle(FILE_NAME, { create: false });
    const text = await (await fh.getFile()).text();
    const doc = JSON.parse(text);
    if (
      doc?.version === FORMAT_VERSION &&
      stampsEqual(doc.stamp, stamp) &&
      Array.isArray(doc.chunks)
    ) {
      const clean = [];
      const seen = new Set();
      for (const pair of doc.chunks) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const id = pair[0] | 0;
        const idx = pair[1] >>> 0;
        if ((id !== 1 && id !== 2) || !Number.isFinite(pair[1]) || pair[1] < 0) continue;
        const k = idx * 4 + id;
        if (seen.has(k)) continue;
        seen.add(k);
        clean.push([id, idx]);
        if (clean.length >= maxChunks) break;
      }
      loadedChunks = clean;
      hasValidSaved = clean.length > 0;
      blobStampMatch = hasValidSaved;
    }
  } catch {}

  const recorded = [];
  const seenRec = new Set();
  let recording = true;
  let saved = false;
  let blobSaved = false;
  let blobSaving = false;
  let blobLoaded = 0;
  let blobBytes = 0;
  let prefetched = 0;
  let hits = 0;

  return {
    loadedChunks,
    hasValidSaved,
    isRecording() {
      return recording && recorded.length < maxChunks;
    },
    record(id, chunkIdx) {
      if (!recording || (id !== 1 && id !== 2) || chunkIdx < 0) return false;
      if (recorded.length >= maxChunks) {
        recording = false;
        return false;
      }
      const k = chunkIdx * 4 + id;
      if (seenRec.has(k)) return false;
      seenRec.add(k);
      recorded.push([id, chunkIdx]);
      return true;
    },
    notePrefetched(n = 1) {
      prefetched += n;
    },
    noteHit(n = 1) {
      hits += n;
    },
    // Stream previously cached read-only rootfs.img (diskId=1) 128 KiB blocks
    // directly into disks.cache before VM start, removing File.slice() overhead.
    async preloadBlocks(disks) {
      if (!blobStampMatch || !disks?.cache) return { loaded: 0, ms: 0 };
      const t0 = performance.now();
      let sh = null;
      try {
        const fh = await root.getFileHandle(BLOB_NAME, { create: false });
        let buf;
        if (typeof fh.createSyncAccessHandle === 'function') {
          sh = await fh.createSyncAccessHandle();
          const sz = sh.getSize();
          if (sz < BLOB_HDR || sz > maxBlobBytes) return { loaded: 0, ms: 0 };
          await ensureLz4(lz4Module);
          buf = new Uint8Array(sz);
          let off = 0;
          while (off < sz) {
            const take = Math.min(READ_WIN, sz - off);
            const r = sh.read(buf.subarray(off, off + take), { at: off });
            if (r <= 0) break;
            off += r;
          }
          if (off !== sz) return { loaded: 0, ms: 0 };
        } else {
          const f = await fh.getFile();
          if (f.size < BLOB_HDR || f.size > maxBlobBytes) return { loaded: 0, ms: 0 };
          await ensureLz4(lz4Module);
          buf = new Uint8Array(await f.arrayBuffer());
        }
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        if (dv.getUint32(0, true) !== BLOB_MAGIC || dv.getUint32(4, true) !== FORMAT_VERSION) {
          return { loaded: 0, ms: 0 };
        }
        const szLo = dv.getUint32(8, true);
        const szHi = dv.getUint32(12, true);
        const expectedRootSize = szLo + szHi * 4294967296;
        const dLo = dv.getUint32(20, true);
        const dHi = dv.getUint32(24, true);
        const expectedDataSize = dLo + dHi * 4294967296;
        if (expectedRootSize !== stamp.rootSize || expectedDataSize !== stamp.dataSize) return { loaded: 0, ms: 0 };
        const count = dv.getUint32(16, true);
        let pos = BLOB_HDR;
        let loaded = 0;
        const limit = Math.min(count, disks.cacheBlocks || maxChunks);
        for (let i = 0; i < limit && pos + REC_HDR <= buf.byteLength; i++) {
          const chunkIdx = dv.getUint32(pos, true);
          const rawLen = dv.getUint32(pos + 4, true);
          const flags = dv.getUint32(pos + 8, true);
          const compLen = dv.getUint32(pos + 12, true);
          pos += REC_HDR;
          if (rawLen === 0 || rawLen > CHUNK_BYTES || pos + compLen > buf.byteLength) break;
          const payload = buf.subarray(pos, pos + compLen);
          pos += compLen;
          const diskId = ((flags >>> 8) & 3) || 1;
          if (diskId !== 1 && diskId !== 2) continue;
          const key = chunkIdx * 4 + diskId;
          if (disks.cache.has(key)) continue;
          let raw;
          if (flags & FLAG_LZ4) {
            raw = new Uint8Array(rawLen);
            lz4Decompress(payload, rawLen, raw);
          } else {
            raw = payload.slice();
          }
          if (disks.cache.size >= (disks.cacheBlocks || maxChunks)) {
            disks.cache.delete(disks.cache.keys().next().value);
          }
          disks.cache.set(key, raw);
          loaded++;
        }
        blobLoaded = loaded;
        blobBytes = buf.byteLength;
        return { loaded, bytes: buf.byteLength, ms: Math.round(performance.now() - t0) };
      } catch {
        return { loaded: 0, ms: 0 };
      } finally {
        try { sh?.close(); } catch {}
      }
    },
    // Persist hot immutable base image blocks (diskId=1 rootfs.img + diskId=2 data.img)
    // into one sequential LZ4 OPFS blob cooperatively while idle (yielding between tiny
    // slices so the GPU/input worker thread never stalls during interactive frames/drag).
    async saveBlocks(disks, shouldPause = null) {
      if (blobSaved || blobSaving || blobLoaded > 0 || !disks?.cache) return false;
      blobSaving = true;
      const hashTable = new Int32Array(1 << 14);
      const scratch = new Uint8Array(CHUNK_BYTES + 2048);
      let sh = null;
      let writtenCount = 0;
      let writePos = 0;
      try {
        await ensureLz4(lz4Module);
        const readChunk = typeof disks.read === 'function'
          ? (id, idx) => {
              const file = disks.files?.[id];
              if (!file) return null;
              const off = idx * CHUNK_BYTES;
              if (off >= file.size) return null;
              return disks.read(file.slice(off, Math.min(file.size, off + CHUNK_BYTES)));
            }
          : null;
        // Build lightweight (id, idx) worklist without reading file bytes upfront.
        const work = [];
        const picked = new Set();
        for (const [id, idx] of recorded) {
          if (id !== 1 && id !== 2) continue;
          const k = idx * 4 + id;
          if (picked.has(k)) continue;
          picked.add(k);
          work.push([id, idx, k]);
        }
        for (const [k, bytes] of disks.cache) {
          if (work.length >= maxChunks) break;
          const id = k & 3;
          if ((id !== 1 && id !== 2) || picked.has(k) || !bytes?.byteLength) continue;
          picked.add(k);
          work.push([id, Math.floor(k / 4), k]);
        }
        if (!work.length) return false;

        // Offload full 1,000-1,536 block LZ4 blob creation to an ephemeral background
        // ckpt-worker.js off the GPU/CPU0 worker thread (zero frame stalls, writes ALL
        // recorded hot boot blocks instead of pausing at 96/1,536!).
        if (typeof Worker === 'function' && !opfsRoot && disks.files?.[1]) {
          try {
            const w = new Worker(new URL('./ckpt-worker.js', import.meta.url), { type: 'module' });
            const res = await new Promise((resolve) => {
              const finish = (val) => {
                try { w.terminate(); } catch {}
                resolve(val);
              };
              w.onmessage = ({ data }) => finish(data);
              w.onerror = () => finish(null);
              w.postMessage({
                op: 'write-boot-blob',
                id: 1,
                files: { 1: disks.files[1], 2: disks.files[2] },
                work: work.map(([id, idx]) => [id, idx]),
                stamp,
                maxBlobBytes,
                blobName: BLOB_NAME,
                lz4Url: new URL('./lz4', import.meta.url).href,
                formatVersion: FORMAT_VERSION,
                touchActive: modShared?.touchActive?.buffer || null,
              });
            });
            if (res?.ok && res.writtenCount > 0) {
              blobBytes = res.blobBytes || 0;
              blobSaved = true;
              return true;
            }
          } catch {}
        }

        const hdr = new Uint8Array(BLOB_HDR);
        const hdv = new DataView(hdr.buffer);
        hdv.setUint32(0, BLOB_MAGIC, true);
        hdv.setUint32(4, FORMAT_VERSION, true);
        hdv.setUint32(8, stamp.rootSize >>> 0, true);
        hdv.setUint32(12, Math.floor(stamp.rootSize / 4294967296) >>> 0, true);
        hdv.setUint32(16, 0, true);
        hdv.setUint32(20, stamp.dataSize >>> 0, true);
        hdv.setUint32(24, Math.floor(stamp.dataSize / 4294967296) >>> 0, true);

        const recHdr = new Uint8Array(REC_HDR);
        const rdv = new DataView(recHdr.buffer);
        const SLICE = shouldPause ? 16 : work.length;
        let inSlice = 0;
        for (const [id, idx, k] of work) {
          if (shouldPause) {
            let pauseState = shouldPause();
            while (pauseState === true) {
              await new Promise(r => setTimeout(r, 400));
              pauseState = shouldPause();
            }
            if (pauseState === 'abort') break;
          }
          const bytes = disks.cache.get(k) || (readChunk ? readChunk(id, idx) : null);
          if (!bytes || !bytes.byteLength || bytes.byteLength > CHUNK_BYTES) continue;
          const rawLen = bytes.byteLength;
          const comp = rawLen >= 256 ? lz4Compress(bytes, hashTable, scratch, rawLen - 64) : null;
          const payload = comp || bytes;
          const recLen = REC_HDR + payload.byteLength;
          // Open and truncate the OPFS blob only once the first real chunk is ready,
          // so an early abort never leaves a 28-byte empty header file behind.
          if (!sh) {
            const fh = await root.getFileHandle(BLOB_NAME, { create: true });
            if (typeof fh.createSyncAccessHandle !== 'function') return false;
            sh = await fh.createSyncAccessHandle();
            sh.truncate(0);
            sh.write(hdr, { at: 0 });
            writePos = BLOB_HDR;
          }
          if (writePos + recLen > maxBlobBytes) break;
          rdv.setUint32(0, idx >>> 0, true);
          rdv.setUint32(4, rawLen >>> 0, true);
          rdv.setUint32(8, (comp ? FLAG_LZ4 : 0) | ((id & 3) << 8), true);
          rdv.setUint32(12, payload.byteLength >>> 0, true);
          sh.write(recHdr, { at: writePos });
          sh.write(payload, { at: writePos + REC_HDR });
          writePos += recLen;
          writtenCount++;
          if ((writtenCount & 63) === 0) {
            hdv.setUint32(16, writtenCount >>> 0, true);
            sh.write(hdr, { at: 0 });
            blobBytes = writePos;
          }
          inSlice++;
          if (shouldPause && inSlice >= SLICE) {
            inSlice = 0;
            await new Promise(r => setTimeout(r, 4));
          }
        }
        if (sh && writtenCount > 0) {
          hdv.setUint32(16, writtenCount >>> 0, true);
          sh.write(hdr, { at: 0 });
          sh.flush();
          blobBytes = writePos;
          if (writtenCount >= Math.min(work.length, 64) || writtenCount === work.length) {
            blobSaved = true;
          }
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        blobSaving = false;
        try { sh?.close(); } catch {}
      }
    },
    async save() {
      recording = false;
      if (saved || !recorded.length) return false;
      saved = true;
      try {
        const fh = await root.getFileHandle(FILE_NAME, { create: true });
        const bytes = enc.encode(JSON.stringify({
          version: FORMAT_VERSION,
          stamp,
          chunks: recorded,
        }));
        if (typeof fh.createSyncAccessHandle === 'function') {
          const sh = await fh.createSyncAccessHandle();
          try {
            sh.truncate(0);
            sh.write(bytes, { at: 0 });
            sh.flush();
          } finally {
            sh.close();
          }
        } else if (typeof fh.createWritable === 'function') {
          const w = await fh.createWritable();
          await w.write(bytes);
          await w.close();
        } else {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    },
    stats() {
      return {
        loaded: loadedChunks.length,
        recorded: recorded.length,
        prefetched,
        hits,
        saved,
        blobLoaded,
        blobBytes,
      };
    },
  };
}
