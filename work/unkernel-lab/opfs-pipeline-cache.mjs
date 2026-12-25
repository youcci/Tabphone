// SPDX-License-Identifier: AGPL-3.0-only
// Persistent local OPFS WebGPU GPURenderPipeline prewarming cache for Tabphone v6.
// Records minimal descriptor + WGSL payloads of hot guest render pipelines keyed by
// (compilerDigest, GPU feature set) and compiles them asynchronously via
// device.createRenderPipelineAsync() in parallel batches during early boot before
// SpringBoard draws its first frame. Never exported or shared off-device.

import { hashBytes } from './opfs-shader-cache.mjs';
import { dynamicPipelineLayout } from '../app/metal-view.mjs';

const DIR_NAME = 'tabphone-v6-pipeline-cache';
const META_NAME = 'meta.json';
const LOG_NAME = 'cache.bin';
const MANIFEST_NAME = 'validated.txt';
const FORMAT_VERSION = 4;
const RECORD_MAGIC = 0x54505031; // 'TPP1'
const MAX_CACHE_BYTES = 12 * 1024 * 1024;
const MAX_ENTRIES = 256;
const MAX_VALIDATED = 2048;
const PREWARM_BATCH = 8;

const enc = new TextEncoder();
const dec = new TextDecoder();

async function getRootDir(opfsRoot) {
  if (opfsRoot) return opfsRoot;
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  return navigator.storage.getDirectory();
}

export async function clearOpfsPipelineCache(opfsRoot = null) {
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return false;
    await root.removeEntry(DIR_NAME, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

export function gpuFeatureDigest(gpu) {
  if (!gpu?.features) return 'none';
  return [...gpu.features].sort().join(',');
}

// Pipelines accepted by one adapter and browser build may fail on another. Null
// means they can't be told apart, so nothing outlives the session.
async function validationSignature(gpu) {
  const info = gpu.adapterInfo, nav = globalThis.navigator;
  const id = [info?.vendor, info?.architecture, info?.device, info?.description];
  const versions = await nav?.userAgentData?.getHighEntropyValues?.(['fullVersionList']).catch(() => null);
  const browser = versions?.fullVersionList ?? nav?.userAgent;
  return id.some(Boolean) && browser ? JSON.stringify([id, gpuFeatureDigest(gpu), browser]) : null;
}

function buildDescriptor(gpu, rec) {
  const module = gpu.createShaderModule({ label: rec.label || 'Guest Pipeline', code: rec.code });
  const dyn = rec.dynSpec ? dynamicPipelineLayout(gpu, rec.dynSpec) : null;
  const descriptor = {
    layout: dyn ? dyn.pipelineLayout : 'auto',
    vertex: { module, entryPoint: 'vs', buffers: rec.buffers },
    primitive: { frontFace: 'cw' },
    multisample: { count: rec.samples, alphaToCoverageEnabled: !!(rec.flags & 1) },
  };
  if (rec.targets !== undefined && rec.targets !== null) {
    descriptor.fragment = { module, entryPoint: 'fs', targets: rec.targets };
  }
  if (rec.depthFormat) {
    descriptor.depthStencil = {
      format: rec.depthFormat,
      depthWriteEnabled: false,
      depthCompare: 'always',
    };
  }
  return descriptor;
}

export async function openOpfsPipelineCache({
  gpu,
  compilerBytes,
  opfsRoot = null,
  maxBytes = MAX_CACHE_BYTES,
  prewarm = true,
  manifest = typeof LAB_ASYNC_PIPELINE !== 'undefined' && LAB_ASYNC_PIPELINE,
} = {}) {
  if (!gpu || !compilerBytes?.byteLength) return null;
  const root = await getRootDir(opfsRoot).catch(() => null);
  if (!root && !manifest) return null;

  const cacheDigest = hashBytes(compilerBytes) + '|' + gpuFeatureDigest(gpu);
  const readyMap = new Map();
  const inflightMap = new Map();
  const knownKeys = new Set();
  const loadedRecords = [];

  let handle = null;
  let writePos = 0;
  let loaded = 0;
  let prewarmed = 0;
  let hits = 0;
  let inflightHits = 0;
  let misses = 0;
  let saved = 0;
  let failed = 0;
  let disabled = false;
  let closed = false;
  let dirty = false;
  const pendingWrites = [];
  // Hashes of the pipeline keys this adapter and browser have accepted, saved
  // one per line after the signature. A torn or foreign file only costs the
  // head start, because an unknown pipeline is validated as usual.
  const validated = new Set();
  let signature = null;
  let manifestHandle = null;
  let manifestDirty = false;

  try {
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: true });
    if (manifest) {
      try {
        signature = await validationSignature(gpu);
        if (signature) {
          const file = await dir.getFileHandle(MANIFEST_NAME, { create: true });
          manifestHandle = await file.createSyncAccessHandle();
          const buf = new Uint8Array(manifestHandle.getSize());
          manifestHandle.read(buf, { at: 0 });
          const [head, ...hashes] = dec.decode(buf).split('\n');
          if (head === signature) for (const hash of hashes.slice(0, MAX_VALIDATED)) validated.add(hash);
        }
      } catch {}
    }
    let match = false;
    try {
      const mh = await dir.getFileHandle(META_NAME, { create: false });
      const meta = JSON.parse(await (await mh.getFile()).text());
      match = meta?.version === FORMAT_VERSION && meta?.cacheDigest === cacheDigest;
    } catch {}

    const logFile = await dir.getFileHandle(LOG_NAME, { create: true });
    if (typeof logFile.createSyncAccessHandle !== 'function') throw Error('No synchronous OPFS access');
    handle = await logFile.createSyncAccessHandle();

    if (!match) {
      handle.truncate(0);
      handle.flush();
      const metaFile = await dir.getFileHandle(META_NAME, { create: true });
      const mh = await metaFile.createSyncAccessHandle();
      try {
        const bytes = enc.encode(JSON.stringify({ version: FORMAT_VERSION, cacheDigest }));
        mh.truncate(0);
        mh.write(bytes, { at: 0 });
        mh.flush();
      } finally {
        mh.close();
      }
      writePos = 0;
    } else {
      const size = handle.getSize();
      if (size > 0 && size <= maxBytes) {
        const buf = new Uint8Array(size);
        const got = handle.read(buf, { at: 0 });
        const dv = new DataView(buf.buffer, buf.byteOffset, got);
        let pos = 0;
        while (pos + 8 <= got && loadedRecords.length < MAX_ENTRIES) {
          const magic = dv.getUint32(pos, true);
          const len = dv.getUint32(pos + 4, true);
          const recLen = 8 + len;
          if (magic !== RECORD_MAGIC || len === 0 || len > 524288 || pos + recLen > got) break;
          try {
            const rec = JSON.parse(dec.decode(buf.subarray(pos + 8, pos + recLen)));
            if (rec?.key && typeof rec.code === 'string' && (Array.isArray(rec.targets) || rec.targets === null) && !knownKeys.has(rec.key)) {
              knownKeys.add(rec.key);
              loadedRecords.push(rec);
              loaded++;
            }
          } catch {
            break;
          }
          pos += recLen;
        }
        writePos = pos;
        if (pos < got) handle.truncate(pos);
      } else if (size > maxBytes) {
        handle.truncate(0);
        writePos = 0;
      }
    }
  } catch {
    try { handle?.close(); } catch {}
    try { manifestHandle?.close(); } catch {}
    if (!manifest) return null;
    handle = manifestHandle = null; // remember for this session only
  }

  const keyHash = key => hashBytes(enc.encode(key));
  const saveManifest = () => {
    if (!manifestHandle || !manifestDirty) return;
    manifestDirty = false;
    try {
      manifestHandle.truncate(0);
      manifestHandle.write(enc.encode([signature, ...validated].join('\n')), { at: 0 });
      manifestHandle.flush();
    } catch {
      try { manifestHandle.close(); } catch {}
      manifestHandle = null;
    }
  };

  let prewarmPromise = Promise.resolve();
  if (prewarm && loadedRecords.length && typeof gpu.createRenderPipelineAsync === 'function') {
    prewarmPromise = (async () => {
      for (let i = 0; i < loadedRecords.length && !closed; i += PREWARM_BATCH) {
        const slice = loadedRecords.slice(i, i + PREWARM_BATCH);
        await Promise.all(slice.map(async (rec) => {
          if (closed || readyMap.has(rec.key)) return;
          try {
            const descriptor = buildDescriptor(gpu, rec);
            const sharedVariants = new Map();
            const baked = { handle: null, descriptor, sharedVariants, _stripPrewarmed: false };
            baked.pending = gpu.createRenderPipelineAsync(descriptor).then((pipeHandle) => {
              baked.handle = pipeHandle;
              baked.pending = null;
              if (rec.label === 'Guest QuartzCore' && !rec.depthFormat && !baked._stripPrewarmed) {
                baked._stripPrewarmed = true;
                gpu.createRenderPipelineAsync({
                  ...descriptor,
                  primitive: { frontFace: 'cw', cullMode: 'none', topology: 'triangle-strip' },
                }).then((sp) => {
                  if (!sharedVariants.has(4)) sharedVariants.set(4, sp);
                }, () => {});
              }
              readyMap.set(rec.key, baked);
              prewarmed++;
            });
            inflightMap.set(rec.key, baked);
            await baked.pending;
          } catch {
            failed++;
          } finally {
            inflightMap.delete(rec.key);
          }
        }));
      }
    })();
  }

  return {
    cacheDigest,
    prewarmPromise,
    async get(key) {
      const ready = readyMap.get(key);
      if (ready) {
        hits++;
        return ready;
      }
      const baked = inflightMap.get(key);
      if (baked) {
        await baked.pending.catch(() => {});
        if (baked.handle) {
          inflightHits++;
          return baked;
        }
      }
      misses++;
      return null;
    },
    // get() without the wait. The entry of a running prewarm has no handle yet.
    peek(key) {
      const baked = readyMap.get(key) ?? inflightMap.get(key) ?? null;
      if (!baked) misses++;
      else if (baked.handle) hits++;
      else inflightHits++;
      return baked;
    },
    validated(key) {
      return validated.size > 0 && validated.has(keyHash(key));
    },
    markValidated(key) {
      if (!manifest) return;
      const hash = keyHash(key);
      if (validated.has(hash)) return;
      if (validated.size >= MAX_VALIDATED) validated.delete(validated.values().next().value);
      validated.add(hash);
      manifestDirty = true;
    },
    forget(key) {
      if (validated.delete(keyHash(key))) manifestDirty = true;
    },
    put(key, rec) {
      if (!key || !rec?.code || knownKeys.has(key) || knownKeys.size >= MAX_ENTRIES) return false;
      knownKeys.add(key);
      if (disabled || !handle) return false;
      try {
        const payload = enc.encode(JSON.stringify({
          key,
          label: rec.label,
          buffers: rec.buffers,
          targets: rec.targets,
          samples: rec.samples,
          flags: rec.flags,
          depthFormat: rec.depthFormat ?? null,
          dynSpec: rec.dynSpec ?? null,
          code: rec.code,
        }));
        const recLen = 8 + payload.byteLength;
        if (recLen > 524288 || writePos + recLen > maxBytes) return false;
        const out = new Uint8Array(recLen);
        const dv = new DataView(out.buffer);
        dv.setUint32(0, RECORD_MAGIC, true);
        dv.setUint32(4, payload.byteLength, true);
        out.set(payload, 8);
        pendingWrites.push(out);
        dirty = true;
        return true;
      } catch {
        disabled = true;
        return false;
      }
    },
    flush(maxBatch = Infinity) {
      saveManifest();
      if (!handle || disabled || (!pendingWrites.length && !dirty)) return 0;
      let writtenCount = 0;
      try {
        while (pendingWrites.length && writtenCount < maxBatch) {
          const out = pendingWrites[0];
          if (writePos + out.byteLength > maxBytes) {
            pendingWrites.length = 0;
            break;
          }
          const written = handle.write(out, { at: writePos });
          if (written !== out.byteLength) {
            disabled = true;
            pendingWrites.length = 0;
            return writtenCount;
          }
          pendingWrites.shift();
          writePos += out.byteLength;
          saved++;
          writtenCount++;
        }
        if (!pendingWrites.length && dirty) {
          handle.flush();
          dirty = false;
        }
      } catch {
        disabled = true;
        pendingWrites.length = 0;
      }
      return writtenCount;
    },
    close() {
      closed = true;
      this.flush(Infinity);
      try { handle?.close(); } catch {}
      try { manifestHandle?.close(); } catch {}
      handle = manifestHandle = null;
    },
    stats() {
      return { loaded, prewarmed, hits, inflightHits, misses, saved, pending: pendingWrites.length, failed, bytes: writePos, validated: validated.size };
    },
  };
}
