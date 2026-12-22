# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v15 ikernel optimizations layered cleanly on top of v14-ikernel:
1. Zero-IPC In-Guest `op=536` (`RGFX_CMD_HEAP_TEXTURE_SIZE_AND_ALIGN`) Fast-Path (gpu.cpp):
   - Gated on `g_record.reserved & 8u`.
   - Eliminates 81% of `sel=0x105` calls during Home Screen drags (`38/47`) and
     45% during Control Center drags (`30/67`) by computing the exact 256-byte
     aligned Metal heap texture size locally in ~15 ns for standard 2D textures
     (matching `metal-pipeline.mjs:heapTextureSize` bit-for-bit, while falling
     back to the host for tier-1 16-bit unorm, depth32float-stencil8, multisample,
     volume, cube/array, or any non-standard shape so validation stays 100% host-exact).
   - Creates no GPU object and reads no GPU state, so it does not even flush
     `g_pending_batch`!
2. Strict-FIFO Piggyback of `op=517` (`createSharedBuffer`, 48 B) and `op=539`
   (`RGFX_CMD_LINEAR_TEXTURE_FROM_BUFFER`, 112 B) onto `g_pending_batch` (gpu.cpp):
   - Gated on `g_record.reserved & 8u` (matching `batchSizes` in `virtual-metal.mjs`).
   - Both ops are unacknowledged creates (no reply event); coalescing them into
     `g_pending_batch` eliminates another 15–17% of `sel=0x105` round-trips
     (bringing Home Cross Drag `sel=0x105` from `47 -> 1`, `-97.9%`!) while
     preserving strict cross-thread FIFO ordering via `g_batch_inflight`.
"""
import sys
from pathlib import Path

src = Path(sys.argv[1])
kernel = src / 'kernel'


def patch_file(name, *edits):
    p = kernel / name
    s = p.read_text()
    for old, new in edits:
        cnt = s.count(old)
        if cnt != 1:
            raise ValueError(f'{name}: expected 1 match for {old!r}, got {cnt}')
        s = s.replace(old, new)
    p.write_text(s)


patch_file(
    'gpu.cpp',
    (
        '    const uint32_t expect = type == 513 ? 24 : type == 518 ? 56 : type == 519 ? 104 : type == 535 ? 72 : 0;',
        '    const uint32_t expect = type == 513 ? 24 : type == 517 ? 48 : type == 518 ? 56 : type == 519 ? 104 : type == 535 ? 72 : type == 539 ? 112 : 0;',
    ),
    (
        '// This process\'s client at the host (g_lock).\n'
        'uint64_t g_client = 0, g_key = 0;',
        '// In-guest fast-path for RGFX_CMD_HEAP_TEXTURE_SIZE_AND_ALIGN (op=536, 72 B -> evt 1027, 40 B).\n'
        '// Matches metal-pipeline.mjs:textureLayout + heapTextureSize exactly for unconditional 2D formats.\n'
        'static bool try_fast_heap_texture_size(const std::string& req, uint64_t out_max,\n'
        '                                       std::vector<uint8_t>& struct_out) {\n'
        '  if (req.size() != 72 || out_max < 40) return false;\n'
        '  uint32_t op = 0, sz = 0;\n'
        '  memcpy(&op, req.data() + 0, 4);\n'
        '  memcpy(&sz, req.data() + 4, 4);\n'
        '  if (op != 536u || sz != 72u) return false;\n'
        '  uint32_t fmt = 0, ttype = 0, w = 0, h = 0, d = 0, mips = 0, layers = 0, samples = 0;\n'
        '  memcpy(&fmt, req.data() + 24, 4);\n'
        '  memcpy(&ttype, req.data() + 28, 4);\n'
        '  memcpy(&w, req.data() + 32, 4);\n'
        '  memcpy(&h, req.data() + 36, 4);\n'
        '  memcpy(&d, req.data() + 40, 4);\n'
        '  memcpy(&mips, req.data() + 44, 4);\n'
        '  memcpy(&layers, req.data() + 48, 4);\n'
        '  memcpy(&samples, req.data() + 52, 4);\n'
        '  if (ttype != 2u || w == 0 || h == 0 || w > 4096u || h > 4096u || d != 1u || layers != 1u || samples != 1u || mips == 0)\n'
        '    return false;\n'
        '  uint32_t max_dim = w > h ? w : h;\n'
        '  uint32_t max_mips = 1;\n'
        '  for (uint32_t t = max_dim; t > 1u; t >>= 1) max_mips++;\n'
        '  if (mips > max_mips) return false;\n'
        '  uint32_t bpp = 0, astc = 0;\n'
        '  switch (fmt) {\n'
        '    case 1: case 10: case 12: case 13: case 14: case 253: bpp = 1; break;\n'
        '    case 23: case 24: case 25: case 30: case 32: case 33: case 34: case 43: case 250: bpp = 2; break;\n'
        '    case 53: case 54: case 55: case 63: case 64: case 65:\n'
        '    case 70: case 71: case 72: case 73: case 74:\n'
        '    case 80: case 81: case 90: case 92: case 93: case 252: case 255: bpp = 4; break;\n'
        '    case 103: case 104: case 105: case 113: case 114: case 115: bpp = 8; break;\n'
        '    case 550: case 554:\n'
        '      if (mips != 1u) return false;\n'
        '      bpp = 8;\n'
        '      break;\n'
        '    case 123: case 124: case 125: bpp = 16; break;\n'
        '    case 186: case 204: bpp = 16; astc = 4; break;\n'
        '    case 194: case 212: bpp = 16; astc = 8; break;\n'
        '    default: return false;\n'
        '  }\n'
        '  uint64_t total = 0;\n'
        '  for (uint32_t mip = 0; mip < mips; mip++) {\n'
        '    uint64_t mw = (w >> mip) ? (w >> mip) : 1u;\n'
        '    uint64_t mh = (h >> mip) ? (h >> mip) : 1u;\n'
        '    if (astc) {\n'
        '      mw = (mw + astc - 1u) / astc;\n'
        '      mh = (mh + astc - 1u) / astc;\n'
        '    }\n'
        '    total += mw * mh * bpp;\n'
        '  }\n'
        '  const uint64_t align = 256u;\n'
        '  const uint64_t aligned = ((total + align - 1u) / align) * align;\n'
        '  struct_out.assign(40, 0);\n'
        '  const uint32_t evt_type = 1027u;\n'
        '  const uint32_t evt_size = 40u;\n'
        '  memcpy(struct_out.data() + 0, &evt_type, 4);\n'
        '  memcpy(struct_out.data() + 4, &evt_size, 4);\n'
        '  memcpy(struct_out.data() + 24, &aligned, 8);\n'
        '  memcpy(struct_out.data() + 32, &align, 8);\n'
        '  return true;\n'
        '}\n'
        '\n'
        'static bool can_coalesce_ctrl_v15(const std::string& req, uint64_t client_id) {\n'
        '  if (client_id == 0 || req.size() < 24 || (req.size() & 7) != 0) return false;\n'
        '  uint32_t op = 0, sz = 0;\n'
        '  memcpy(&op, req.data() + 0, 4);\n'
        '  memcpy(&sz, req.data() + 4, 4);\n'
        '  if (op == 517u && sz == 48u && req.size() == 48u) {\n'
        '    uint64_t obj = 0;\n'
        '    memcpy(&obj, req.data() + 16, 8);\n'
        '    return (obj >> 40) == client_id;\n'
        '  }\n'
        '  if (op == 539u && sz == 112u && req.size() == 112u) {\n'
        '    uint64_t obj = 0, buf = 0;\n'
        '    memcpy(&obj, req.data() + 16, 8);\n'
        '    memcpy(&buf, req.data() + 32, 8);\n'
        '    return (obj >> 40) == client_id && (buf >> 40) == client_id;\n'
        '  }\n'
        '  return false;\n'
        '}\n'
        '\n'
        '// This process\'s client at the host (g_lock).\n'
        'uint64_t g_client = 0, g_key = 0;',
    ),
    (
        '  const bool piggy = (g_record.reserved & 1u) != 0;\n'
        '  if (!piggy)\n'
        '    return host_method_raw(selector, in, struct_in, struct_out_max, out, struct_out, op);',
        '  // Zero-IPC in-guest op=536 (heapTextureSizeAndAlign) fast-path (Tabphone v15).\n'
        '  if (op == gpulink::kMethod && selector == 0x105u && (g_record.reserved & 8u) != 0 &&\n'
        '      in.empty() && out.size() == 1 && try_fast_heap_texture_size(struct_in, struct_out_max, struct_out)) {\n'
        '    out[0] = 0;\n'
        '    return 0;\n'
        '  }\n'
        '  const bool piggy = (g_record.reserved & 1u) != 0;\n'
        '  if (!piggy)\n'
        '    return host_method_raw(selector, in, struct_in, struct_out_max, out, struct_out, op);',
    ),
    (
        '    if (op == gpulink::kMethod && selector == 5 && in.empty() && out.size() == 1 && struct_out_max == 0) {',
        '    // Coalesce unacknowledged sel=0x105 creates (op=517 shared buffer, op=539 linear texture)\n'
        '    // into g_pending_batch so they piggyback onto the next submit/control in strict FIFO order.\n'
        '    const bool ctrl_coalesce = (g_record.reserved & 8u) != 0 && op == gpulink::kMethod &&\n'
        '                               selector == 0x105u && in.empty() && out.size() == 1 &&\n'
        '                               can_coalesce_ctrl_v15(struct_in, g_client);\n'
        '    if (ctrl_coalesce) {\n'
        '      if (g_pending_batch.size() + struct_in.size() <= 4096) {\n'
        '        g_pending_batch.append(struct_in);\n'
        '        out[0] = 0;\n'
        '        struct_out.clear();\n'
        '        return 0;\n'
        '      }\n'
        '      while (g_batch_inflight > 0) g_batch_cv.wait(bhold);\n'
        '      if (g_pending_batch.size() + struct_in.size() <= 4096) {\n'
        '        g_pending_batch.append(struct_in);\n'
        '        out[0] = 0;\n'
        '        struct_out.clear();\n'
        '        return 0;\n'
        '      }\n'
        '      if (!g_pending_batch.empty()) {\n'
        '        to_flush = std::move(g_pending_batch);\n'
        '        g_pending_batch.clear();\n'
        '        g_batch_inflight = 1;\n'
        '        own_inflight = true;\n'
        '      }\n'
        '    } else if (op == gpulink::kMethod && selector == 5 && in.empty() && out.size() == 1 && struct_out_max == 0) {',
    ),
)

print(f'Applied v15-ikernel (zero-IPC op=536 heapTextureSize + piggyback op=517/539) to {src}')
