// SPDX-License-Identifier: AGPL-3.0-only
// Portable feature-detected WebCodecs hardware/software video decode bridge
// for Tabphone v8 (VideoToolbox / reims-graphics RGFX video wire protocol).
// Supports H.264 (AVC) and HEVC Annex-B bitstreams outputting NV12 planes.

export const DEFAULT_CODECS = Object.freeze({
  h264High: 'avc1.640033',
  h264Main: 'avc1.4d4028',
  h264Baseline: 'avc1.42e01e',
  hevcMain: 'hvc1.1.6.L120.90',
});

export function isWebCodecsSupported(env = globalThis) {
  return typeof env?.VideoDecoder === 'function' && typeof env?.EncodedVideoChunk === 'function';
}

export async function probeCodecSupport(codec, extra = {}, env = globalThis) {
  if (!isWebCodecsSupported(env) || typeof env.VideoDecoder.isConfigSupported !== 'function') {
    return { supported: false, hardwareAccelerated: false, config: null };
  }
  for (const hw of ['prefer-hardware', 'no-preference']) {
    try {
      const cfg = { codec, hardwareAcceleration: hw, optimizeForLatency: true, ...extra };
      const res = await env.VideoDecoder.isConfigSupported(cfg);
      if (res?.supported) {
        return { supported: true, hardwareAccelerated: hw === 'prefer-hardware', config: res.config || cfg };
      }
    } catch {}
  }
  return { supported: false, hardwareAccelerated: false, config: null };
}

export async function createHardwareVideoDecoder(config, { env = globalThis, maxQueue = 4, onFrame, onError } = {}) {
  const probe = await probeCodecSupport(config.codec, config, env);
  if (!probe.supported) return null;
  let closed = false;
  let decodedFrames = 0;
  let droppedFrames = 0;
  const dec = new env.VideoDecoder({
    output(frame) {
      decodedFrames++;
      if (onFrame) onFrame(frame);
      else try { frame.close(); } catch {}
    },
    error(err) {
      onError?.(err);
    },
  });
  dec.configure(probe.config);
  return {
    hardwareAccelerated: probe.hardwareAccelerated,
    decode(bytes, { key = false, timestampUs = 0, durationUs } = {}) {
      if (closed || dec.state !== 'configured') return false;
      if (dec.decodeQueueSize >= maxQueue && !key) {
        droppedFrames++;
        return false;
      }
      const init = { type: key ? 'key' : 'delta', timestamp: timestampUs, data: bytes };
      if (durationUs !== undefined) init.duration = durationUs;
      dec.decode(new env.EncodedVideoChunk(init));
      return true;
    },
    async flush() {
      if (!closed && dec.state === 'configured') await dec.flush();
    },
    stats() {
      return { decodedFrames, droppedFrames, queueSize: dec.decodeQueueSize, hardwareAccelerated: probe.hardwareAccelerated };
    },
    close() {
      if (closed) return;
      closed = true;
      try { dec.close(); } catch {}
    },
  };
}

export const RGFX_VIDEO_CAPS_VERSION = 1;
export const RGFX_VIDEO_CAPS_CODECS = 16;
export const RGFX_VIDEO_CODEC_H264 = 1;
export const RGFX_VIDEO_CODEC_HEVC = 2;
export const RGFX_VIDEO_DECODE = 1;
export const RGFX_VIDEO_H264_PROFILES = 1 | 2 | 4; // Baseline | Main | High
export const RGFX_VIDEO_HEVC_MAIN = 1;
export const RGFX_VIDEO_HEVC_MAIN_10 = 2;
export const RGFX_VIDEO_HEVC_PROFILES = RGFX_VIDEO_HEVC_MAIN;
export const RGFX_VIDEO_FORMAT_NV12 = 1;
export const RGFX_VIDEO_FORMAT_P010 = 2;

export async function probeWebCodecsSupport(VideoDecoderCtor = globalThis.VideoDecoder) {
  if (typeof VideoDecoderCtor !== 'function' || typeof VideoDecoderCtor.isConfigSupported !== 'function') {
    return { supported: false, h264: false, hevc: false, hevc10: false, hwH264: false, hwHevc: false, hwHevc10: false };
  }
  const probeOne = async (codecs) => {
    for (const hw of ['prefer-hardware', 'no-preference']) {
      for (const codec of codecs) {
        try {
          const res = await VideoDecoderCtor.isConfigSupported({
            codec,
            hardwareAcceleration: hw,
            optimizeForLatency: true,
          });
          if (res?.supported) return { ok: true, hw: hw === 'prefer-hardware' };
        } catch {}
      }
    }
    return { ok: false, hw: false };
  };
  const h264 = await probeOne(['avc1.640033', 'avc1.4d4028', 'avc1.42e01e']);
  const hevc = await probeOne(['hvc1.1.6.L120.90', 'hev1.1.6.L120.90']);
  const hevc10 = await probeOne(['hvc1.2.4.L120.B0', 'hev1.2.4.L120.B0', 'hvc1.2.4.L120.90']);
  return {
    supported: h264.ok || hevc.ok || hevc10.ok,
    h264: h264.ok,
    hevc: hevc.ok,
    hevc10: hevc10.ok,
    hwH264: h264.hw,
    hwHevc: hevc.hw,
    hwHevc10: hevc10.hw,
  };
}

// Writes RgfxVideoCaps into the video caps slice of an IGDV device record.
// Layout matches reims_graphics_wire.h exactly (1552 bytes total).
export function writeVideoCaps(recordBytes, caps) {
  const v = new DataView(recordBytes.buffer, recordBytes.byteOffset, recordBytes.byteLength);
  const infoLen = v.getUint32(36, true);
  const videoLen = v.getUint32(40, true);
  const base = 48 + infoLen;
  if (videoLen < 1552 || base + 1552 > recordBytes.byteLength) return 0;
  recordBytes.fill(0, base, base + 1552);
  if (!caps?.supported) return 0;

  const entries = [];
  if (caps.h264) {
    entries.push({
      codec: RGFX_VIDEO_CODEC_H264,
      direction: RGFX_VIDEO_DECODE,
      profiles: RGFX_VIDEO_H264_PROFILES,
      maxLevel: 52, // Level 5.2 (4K60)
      minW: 16, minH: 16, maxW: 4096, maxH: 2304,
      maxDpb: 16, maxRefs: 16,
      formats: RGFX_VIDEO_FORMAT_NV12,
      align: 1,
    });
  }
  if (caps.hevc || (caps.hevc10 && caps.p010)) {
    const allowP010 = !!(caps.hevc10 && caps.p010);
    const profiles = (caps.hevc ? RGFX_VIDEO_HEVC_MAIN : 0) | (allowP010 ? RGFX_VIDEO_HEVC_MAIN_10 : 0);
    const formats = (caps.hevc ? RGFX_VIDEO_FORMAT_NV12 : 0) | (allowP010 ? RGFX_VIDEO_FORMAT_P010 : 0);
    entries.push({
      codec: RGFX_VIDEO_CODEC_HEVC,
      direction: RGFX_VIDEO_DECODE,
      profiles,
      maxLevel: 153, // Level 5.1
      minW: 16, minH: 16, maxW: 4096, maxH: 2304,
      maxDpb: 16, maxRefs: 8,
      formats,
      align: 1,
    });
  }
  if (!entries.length) return 0;
  v.setUint32(base + 0, RGFX_VIDEO_CAPS_VERSION, true);
  v.setUint32(base + 4, entries.length, true);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const at = base + 8 + i * 48;
    v.setUint32(at + 0, e.codec, true);
    v.setUint32(at + 4, e.direction, true);
    v.setUint32(at + 8, e.profiles, true);
    v.setUint32(at + 12, e.maxLevel, true);
    v.setUint32(at + 16, e.minW, true);
    v.setUint32(at + 20, e.minH, true);
    v.setUint32(at + 24, e.maxW, true);
    v.setUint32(at + 28, e.maxH, true);
    v.setUint32(at + 32, e.maxDpb, true);
    v.setUint32(at + 36, e.maxRefs, true);
    v.setUint32(at + 40, e.formats, true);
    v.setUint32(at + 44, e.align, true);
  }
  return entries.length;
}

export function splitAnnexBNals(bytes) {
  const nals = [];
  const n = bytes.byteLength;
  let i = 0;
  let start = -1;
  while (i < n) {
    let sc = 0;
    if (i + 3 < n && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 1) sc = 4;
    else if (i + 2 < n && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) sc = 3;
    if (sc) {
      if (start >= 0 && i > start) nals.push(bytes.subarray(start, i));
      i += sc;
      start = i;
    } else {
      i++;
    }
  }
  if (start >= 0 && n > start) nals.push(bytes.subarray(start, n));
  return nals;
}

export function isKeyFrameAnnexB(codec, bytes) {
  for (const nal of splitAnnexBNals(bytes)) {
    if (!nal.length) continue;
    if (codec === RGFX_VIDEO_CODEC_H264) {
      const t = nal[0] & 0x1f;
      if (t === 5) return true; // IDR slice
    } else if (codec === RGFX_VIDEO_CODEC_HEVC) {
      const t = (nal[0] >>> 1) & 0x3f;
      if (t >= 16 && t <= 21) return true; // BLA / IDR / CRA IRAP
    }
  }
  return false;
}

export function extractAvcCodecString(paramSets) {
  if (!paramSets?.byteLength) return 'avc1.640033';
  for (const nal of splitAnnexBNals(paramSets)) {
    if (nal.length >= 4 && (nal[0] & 0x1f) === 7) {
      const hex = b => b.toString(16).padStart(2, '0');
      return 'avc1.' + hex(nal[1]) + hex(nal[2]) + hex(nal[3]);
    }
  }
  return 'avc1.640033';
}

export function convertFrameBufferToNV12(format, width, height, raw, layout) {
  const w = width, h = height;
  const cw = (w + 1) >>> 1, ch = (h + 1) >>> 1;
  const yPlane = new Uint8Array(w * h);
  const uvPlane = new Uint8Array(cw * 2 * ch);

  if (format === 'NV12') {
    const l0 = layout?.[0] ?? { offset: 0, stride: w };
    const l1 = layout?.[1] ?? { offset: w * h, stride: cw * 2 };
    for (let y = 0; y < h; y++) {
      yPlane.set(raw.subarray(l0.offset + y * l0.stride, l0.offset + y * l0.stride + w), y * w);
    }
    for (let y = 0; y < ch; y++) {
      uvPlane.set(raw.subarray(l1.offset + y * l1.stride, l1.offset + y * l1.stride + cw * 2), y * cw * 2);
    }
    return { width: w, height: h, yPlane, uvPlane, yStride: w, uvStride: cw * 2 };
  }

  if (format === 'I420' || format === 'I420A') {
    const l0 = layout?.[0] ?? { offset: 0, stride: w };
    const l1 = layout?.[1] ?? { offset: w * h, stride: cw };
    const l2 = layout?.[2] ?? { offset: w * h + cw * ch, stride: cw };
    for (let y = 0; y < h; y++) {
      yPlane.set(raw.subarray(l0.offset + y * l0.stride, l0.offset + y * l0.stride + w), y * w);
    }
    for (let y = 0; y < ch; y++) {
      const uOff = l1.offset + y * l1.stride;
      const vOff = l2.offset + y * l2.stride;
      const dstOff = y * cw * 2;
      for (let x = 0; x < cw; x++) {
        uvPlane[dstOff + x * 2] = raw[uOff + x];
        uvPlane[dstOff + x * 2 + 1] = raw[vOff + x];
      }
    }
    return { width: w, height: h, yPlane, uvPlane, yStride: w, uvStride: cw * 2 };
  }

  // RGBA / RGBX / BGRA / BGRX fallback (BT.709 limited-range conversion).
  const isBgr = format === 'BGRA' || format === 'BGRX';
  const l0 = layout?.[0] ?? { offset: 0, stride: w * 4 };
  for (let y = 0; y < h; y++) {
    const row = l0.offset + y * l0.stride;
    for (let x = 0; x < w; x++) {
      const p = row + x * 4;
      const r = raw[p + (isBgr ? 2 : 0)];
      const g = raw[p + 1];
      const b = raw[p + (isBgr ? 0 : 2)];
      yPlane[y * w + x] = Math.min(255, Math.max(0, Math.round(16 + (0.183 * r + 0.614 * g + 0.062 * b))));
      if ((x & 1) === 0 && (y & 1) === 0) {
        const dst = (y >>> 1) * cw * 2 + (x >>> 1) * 2;
        uvPlane[dst] = Math.min(255, Math.max(0, Math.round(128 + (-0.101 * r - 0.339 * g + 0.439 * b))));
        uvPlane[dst + 1] = Math.min(255, Math.max(0, Math.round(128 + (0.439 * r - 0.399 * g - 0.040 * b))));
      }
    }
  }
  return { width: w, height: h, yPlane, uvPlane, yStride: w, uvStride: cw * 2 };
}

// Convert decoded VideoFrame bytes into 10-bit P010 ('x420'/'xf20') two-plane
// layout: 16-bit little-endian samples with the 10-bit value in the MSBs (<< 6).
export function convertFrameBufferToP010(format, width, height, raw, layout) {
  const w = width, h = height;
  const cw = (w + 1) >>> 1, ch = (h + 1) >>> 1;
  const yOut = new Uint16Array(w * h);
  const uvOut = new Uint16Array(cw * 2 * ch);

  if (format === 'P010') {
    const l0 = layout?.[0] ?? { offset: 0, stride: w * 2 };
    const l1 = layout?.[1] ?? { offset: w * h * 2, stride: cw * 4 };
    const yBytes = new Uint8Array(yOut.buffer);
    const uvBytes = new Uint8Array(uvOut.buffer);
    for (let y = 0; y < h; y++) {
      yBytes.set(raw.subarray(l0.offset + y * l0.stride, l0.offset + y * l0.stride + w * 2), y * w * 2);
    }
    for (let y = 0; y < ch; y++) {
      uvBytes.set(raw.subarray(l1.offset + y * l1.stride, l1.offset + y * l1.stride + cw * 4), y * cw * 4);
    }
    return { width: w, height: h, yPlane: yBytes, uvPlane: uvBytes, yStride: w * 2, uvStride: cw * 4, deep: true };
  }

  if (format === 'I420P10' || format === 'I420AP10' || format === 'I422P10' || format === 'I444P10') {
    const l0 = layout?.[0] ?? { offset: 0, stride: w * 2 };
    const subX = format === 'I444P10' ? 0 : 1;
    const subY = format === 'I420P10' || format === 'I420AP10' ? 1 : 0;
    const srcCw = subX ? cw : w;
    const srcCh = subY ? ch : h;
    const l1 = layout?.[1] ?? { offset: l0.offset + h * l0.stride, stride: srcCw * 2 };
    const l2 = layout?.[2] ?? { offset: l1.offset + srcCh * l1.stride, stride: srcCw * 2 };
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let y = 0; y < h; y++) {
      const row = l0.offset + y * l0.stride;
      const dst = y * w;
      for (let x = 0; x < w; x++) {
        yOut[dst + x] = (dv.getUint16(row + x * 2, true) & 0x3ff) << 6;
      }
    }
    for (let y = 0; y < ch; y++) {
      const sy = subY ? y : Math.min(h - 1, y * 2);
      const uRow = l1.offset + sy * l1.stride;
      const vRow = l2.offset + sy * l2.stride;
      const dst = y * cw * 2;
      for (let x = 0; x < cw; x++) {
        const sx = subX ? x : Math.min(w - 1, x * 2);
        uvOut[dst + x * 2] = (dv.getUint16(uRow + sx * 2, true) & 0x3ff) << 6;
        uvOut[dst + x * 2 + 1] = (dv.getUint16(vRow + sx * 2, true) & 0x3ff) << 6;
      }
    }
    return {
      width: w,
      height: h,
      yPlane: new Uint8Array(yOut.buffer),
      uvPlane: new Uint8Array(uvOut.buffer),
      yStride: w * 2,
      uvStride: cw * 4,
      deep: true,
    };
  }

  // Fallback: convert via 8-bit NV12 and shift 8-bit samples into the upper 8 bits of 16-bit P010.
  const nv = convertFrameBufferToNV12(format, width, height, raw, layout);
  for (let i = 0; i < nv.yPlane.length; i++) yOut[i] = nv.yPlane[i] << 8;
  for (let i = 0; i < nv.uvPlane.length; i++) uvOut[i] = nv.uvPlane[i] << 8;
  return {
    width: w,
    height: h,
    yPlane: new Uint8Array(yOut.buffer),
    uvPlane: new Uint8Array(uvOut.buffer),
    yStride: w * 2,
    uvStride: cw * 4,
    deep: true,
  };
}

export function createWebCodecsSession(codec, options = {}) {
  const VideoDecoderCtor = options.VideoDecoder ?? globalThis.VideoDecoder;
  const EncodedChunkCtor = options.EncodedVideoChunk ?? globalThis.EncodedVideoChunk;
  if (typeof VideoDecoderCtor !== 'function' || typeof EncodedChunkCtor !== 'function') {
    throw Error('WebCodecs VideoDecoder unavailable');
  }
  const preferHw = options.preferHardware !== false;
  let decoder = null;
  let configuredCodec = '';
  let cachedParamSets = new Uint8Array(0);
  let timestampUs = 0;
  let pendingFrames = [];
  let frameWaiters = [];
  let pendingError = null;
  let decodedCount = 0;
  let sawKeyFrame = false;
  let needsReplay = false;
  let gopChunks = [];

  const wakeWaiters = () => {
    while (frameWaiters.length) {
      const fn = frameWaiters.shift();
      try { fn(); } catch {}
    }
  };

  const ensureConfigured = (codecString) => {
    if (decoder && decoder.state === 'configured' && configuredCodec === codecString) return;
    if (decoder) {
      try { decoder.close(); } catch {}
    }
    pendingFrames = [];
    pendingError = null;
    sawKeyFrame = false;
    needsReplay = false;
    gopChunks = [];
    decoder = new VideoDecoderCtor({
      output(frame) {
        pendingFrames.push(frame);
        wakeWaiters();
      },
      error(err) {
        pendingError = err;
        wakeWaiters();
      },
    });
    const config = {
      codec: codecString,
      hardwareAcceleration: preferHw ? 'prefer-hardware' : 'no-preference',
      optimizeForLatency: true,
    };
    if (codec === RGFX_VIDEO_CODEC_H264) config.avc = { format: 'annexb' };
    else if (codec === RGFX_VIDEO_CODEC_HEVC) config.hevc = { format: 'annexb' };
    decoder.configure(config);
    configuredCodec = codecString;
  };

  const waitForFrame = (timeoutMs = 20) => {
    if (pendingFrames.length || pendingError) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      frameWaiters.push(finish);
    });
  };

  return {
    codec,
    stats() {
      return { codec, decodedCount, configuredCodec };
    },
    async decode(bitstream, parameterSets = null, { deep = false } = {}) {
      if (parameterSets?.byteLength) {
        cachedParamSets = new Uint8Array(parameterSets);
      }
      const key = isKeyFrameAnnexB(codec, bitstream);
      let codecString = configuredCodec;
      if (!codecString || parameterSets?.byteLength || key) {
        if (codec === RGFX_VIDEO_CODEC_H264) {
          const src = cachedParamSets.byteLength ? cachedParamSets : bitstream;
          const detected = extractAvcCodecString(src);
          codecString = detected || configuredCodec || 'avc1.640033';
        } else {
          codecString = deep ? 'hvc1.2.4.L120.B0' : 'hvc1.1.6.L120.90';
        }
      }
      ensureConfigured(codecString);
      if (!sawKeyFrame && !key) {
        // W3C WebCodecs requires a keyframe after configure(); skip leading delta/RASL slices.
        return null;
      }

      // Prepend cached SPS/PPS/VPS parameter sets onto keyframes (and whenever updated).
      let payload = bitstream;
      if (cachedParamSets.byteLength && (key || parameterSets?.byteLength)) {
        payload = new Uint8Array(cachedParamSets.byteLength + bitstream.byteLength);
        payload.set(cachedParamSets, 0);
        payload.set(bitstream, cachedParamSets.byteLength);
      }

      if (key) {
        sawKeyFrame = true;
        needsReplay = false;
        gopChunks = [];
      } else if (needsReplay && gopChunks.length) {
        // Previous synchronous RGFX flush drained the DPB; replay the current GOP
        // prefix so the delta frame has intact reference pictures without DataError.
        for (const prev of gopChunks) {
          decoder.decode(new EncodedChunkCtor(prev));
        }
        needsReplay = false;
      }

      const targetTs = timestampUs;
      timestampUs += 33333;
      const chunkInit = {
        type: key ? 'key' : 'delta',
        timestamp: targetTs,
        data: new Uint8Array(payload),
      };
      if (gopChunks.length < 32) gopChunks.push(chunkInit);
      decoder.decode(new EncodedChunkCtor(chunkInit));

      // First wait briefly for zero-latency streaming output (zero flush overhead).
      await waitForFrame(20);
      // If hardware decoder (e.g. Apple VideoToolbox) holds the frame in its reorder
      // pipeline, flush to deliver the synchronous RGFX frame and mark GOP replay.
      let frame = null;
      const pickTarget = () => {
        while (pendingFrames.length) {
          const f = pendingFrames.shift();
          if (f.timestamp === targetTs) {
            if (frame) try { frame.close(); } catch {}
            frame = f;
            return true;
          }
          // Discard replayed prefix frames; keep non-matching only if no target arrives after flush.
          try { f.close(); } catch {}
        }
        return false;
      };
      if (!pickTarget() && !pendingError && decoder.state === 'configured') {
        await decoder.flush();
        needsReplay = true;
        pickTarget();
      }

      if (pendingError) {
        const err = pendingError;
        pendingError = null;
        sawKeyFrame = false;
        needsReplay = false;
        gopChunks = [];
        if (frame) try { frame.close(); } catch {}
        throw err;
      }
      while (pendingFrames.length) {
        try { pendingFrames.shift().close(); } catch {}
      }
      if (!frame) return null;
      try {
        decodedCount++;
        const width = frame.codedWidth || frame.displayWidth;
        const height = frame.codedHeight || frame.displayHeight;
        let targetFormat = frame.format || (deep ? 'I420P10' : 'NV12');
        let allocSize = 0;
        let opts = {};
        if (deep) {
          allocSize = frame.allocationSize();
          targetFormat = frame.format || 'I420P10';
        } else {
          try {
            allocSize = frame.allocationSize({ format: 'NV12' });
            targetFormat = 'NV12';
            opts = { format: 'NV12' };
          } catch {
            allocSize = frame.allocationSize();
            targetFormat = frame.format || 'I420';
          }
        }
        const raw = new Uint8Array(allocSize);
        const layout = await frame.copyTo(raw, opts);
        return deep
          ? convertFrameBufferToP010(targetFormat, width, height, raw, layout)
          : convertFrameBufferToNV12(targetFormat, width, height, raw, layout);
      } finally {
        try { frame.close(); } catch {}
      }
    },
    close() {
      while (pendingFrames.length) {
        try { pendingFrames.shift().close(); } catch {}
      }
      if (decoder) {
        try { decoder.close(); } catch {}
        decoder = null;
      }
    },
  };
}
