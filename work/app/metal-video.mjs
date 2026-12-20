// SPDX-License-Identifier: AGPL-3.0-only
// RGFX video session lifecycle (541) and video encoder pass (op 9, 16384/16385)
// translating iOS VideoToolbox H.264/HEVC decode ops to browser WebCodecs.
import {check, u32, u64} from './metal-wire.mjs';
import {createWebCodecsSession, RGFX_VIDEO_CODEC_H264, RGFX_VIDEO_CODEC_HEVC, RGFX_VIDEO_DECODE} from '../unkernel-lab/webcodecs-video.mjs';

export function createVideoSession(cmd, id, v) {
  check(v.byteLength >= 32, 'video session descriptor');
  const codec = u32(v, 24);
  const direction = u32(v, 28);
  check(direction === RGFX_VIDEO_DECODE && (codec === RGFX_VIDEO_CODEC_H264 || codec === RGFX_VIDEO_CODEC_HEVC),
    'unsupported video session');
  const factory = cmd.memory?.device?.videoSessionFactory ?? createWebCodecsSession;
  const decoder = factory(codec);
  cmd.objects.set(id, {
    kind: 'videoSession',
    codec,
    direction,
    size: 0,
    decoder,
    handle: { destroy() { decoder.close(); } },
  });
  cmd.log(`Opened WebCodecs ${codec === RGFX_VIDEO_CODEC_H264 ? 'H.264' : 'HEVC'} decode session`);
}

export class VideoPass {
  constructor(v, cmd, sync) {
    check(v.byteLength === 8, 'video pass descriptor');
    const session = cmd.objects.get(u64(v, 0));
    check(session?.kind === 'videoSession', 'unknown video session');
    this.cmd = cmd;
    this.session = session;
    this.sync = sync;
  }
  async op(op, v) {
    check(op === 16384 || op === 16385, 'unsupported video op ' + op);
    const wantCodec = op === 16384 ? RGFX_VIDEO_CODEC_H264 : RGFX_VIDEO_CODEC_HEVC;
    check(this.session.codec === wantCodec && v.byteLength >= 48, 'video decode op');
    const bitstreamBufId = u64(v, 0);
    const bitstreamOffset = u64(v, 8);
    const bitstreamSize = u64(v, 16);
    const lumaId = u64(v, 24);
    const chromaId = u64(v, 32);
    const paramSize = u32(v, 40);
    check(bitstreamSize > 0 && bitstreamSize <= (16 << 20), 'video bitstream size');
    check(48 + paramSize <= v.byteLength, 'video parameter sets bounds');
    const buf = this.cmd.objects.get(bitstreamBufId);
    const luma = this.cmd.objects.get(lumaId);
    const chroma = this.cmd.objects.get(chromaId);
    check(buf?.kind === 'buffer' && buf.at && bitstreamOffset + bitstreamSize <= buf.size, 'video bitstream buffer');
    const nv12 = luma?.kind === 'texture' && luma.format === 'r8unorm' && chroma?.kind === 'texture' && chroma.format === 'rg8unorm';
    const p010 = wantCodec === RGFX_VIDEO_CODEC_HEVC && luma?.kind === 'texture' && luma.format === 'r16unorm' && chroma?.kind === 'texture' && chroma.format === 'rg16unorm';
    check(nv12 || p010, 'video output texture format');

    const bitstream = await this.cmd.memory.read(buf.at + bitstreamOffset, bitstreamSize);
    const paramSets = paramSize > 0
      ? new Uint8Array(v.buffer, v.byteOffset + 48, paramSize)
      : null;

    const decoded = await this.session.decoder.decode(bitstream, paramSets, { deep: p010 });
    if (!decoded) return; // e.g. skipped RASL picture

    const copyW = Math.min(decoded.width, luma.width);
    const copyH = Math.min(decoded.height, luma.height);
    const chromaW = Math.min((decoded.width + 1) >>> 1, chroma.width);
    const chromaH = Math.min((decoded.height + 1) >>> 1, chroma.height);

    this.cmd.gpu.queue.writeTexture(
      { texture: luma.handle, mipLevel: luma.baseMip ?? 0, origin: [0, 0, luma.baseSlice ?? 0] },
      decoded.yPlane,
      { offset: 0, bytesPerRow: decoded.yStride, rowsPerImage: decoded.height },
      [copyW, copyH, 1]
    );
    this.cmd.gpu.queue.writeTexture(
      { texture: chroma.handle, mipLevel: chroma.baseMip ?? 0, origin: [0, 0, chroma.baseSlice ?? 0] },
      decoded.uvPlane,
      { offset: 0, bytesPerRow: decoded.uvStride, rowsPerImage: (decoded.height + 1) >>> 1 },
      [chromaW, chromaH, 1]
    );
    this.sync(luma, true);
    this.sync(chroma, true);
  }
}
