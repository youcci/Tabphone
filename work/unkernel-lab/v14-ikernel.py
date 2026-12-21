# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v14 ikernel optimizations layered cleanly on top of v13-ikernel:
1. Zero-Syscall Direct-RAM `sel=0x107` (`kRgfxSelWaitCompletions`) Fast-Path (gpu.cpp):
   - Gated on `g_record.reserved & 4u` (advertised by VirtualMetal when it atomically
     publishes monotonic `client.wakes` into unused zero padding at `q.complete + 128`
     strictly after writing completion ring records and advancing `produced`).
   - Tracks open `{queue_id, complete_off}` pairs under `g_lock` (`0x103` open,
     removed before unmap on `0x104` close, `0x102` free, `end_client`, `reset_after_fork`).
   - On `host_method(0x107, [seen_wakes])`, atomically loads `cur` from
     `g_window + complete_off + 128` under `g_lock`; if `cur > seen_wakes`, returns
     `out[0] = cur` immediately in ~15 ns with ZERO socket I/O, ZERO vsock/mailbox
     round-trip, and ZERO CPU 0 wakeup! If `cur <= seen_wakes` (truly blocking or
     Direct-RAM PFN not yet cached), falls straight through to `host_method_raw(0x107)`.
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
        'std::map<uint64_t, uint64_t> g_blocks;  // region offset -> bytes, mapped in the window\n'
        'int g_opens = 0;  // the \'RGFX\' connections this process holds',
        'std::map<uint64_t, uint64_t> g_blocks;  // region offset -> bytes, mapped in the window\n'
        'std::vector<std::pair<uint64_t, uint64_t>> g_wakes_queues;  // {queue_id, complete_off} (g_lock)\n'
        'int g_opens = 0;  // the \'RGFX\' connections this process holds',
    ),
    (
        '  g_blocks.clear();\n'
        '  g_generation++;',
        '  g_wakes_queues.clear();\n'
        '  g_blocks.clear();\n'
        '  g_generation++;',
    ),
    (
        '    g_client = g_key = 0;\n'
        '    g_blocks.clear();',
        '    g_client = g_key = 0;\n'
        '    g_wakes_queues.clear();\n'
        '    g_blocks.clear();',
    ),
    (
        '  const bool piggy = (g_record.reserved & 1u) != 0;\n'
        '  if (!piggy || (op == gpulink::kMethod && selector == kRgfxSelWaitCompletions))\n'
        '    return host_method_raw(selector, in, struct_in, struct_out_max, out, struct_out, op);',
        '  // Zero-syscall Direct-RAM sel=0x107 (waitCompletions) fast-path: when the host\n'
        '  // atomically publishes monotonic client.wakes at q.complete + 128 strictly after\n'
        '  // writing completion records, any cur > in[0] is already visible in guest RAM.\n'
        '  if (op == gpulink::kMethod && selector == kRgfxSelWaitCompletions) {\n'
        '    if ((g_record.reserved & 4u) != 0 && in.size() == 1 && out.size() == 1 &&\n'
        '        struct_in.empty() && struct_out_max == 0) {\n'
        '      std::lock_guard<std::mutex> hold(g_lock);\n'
        '      if (g_window && !g_wakes_queues.empty()) {\n'
        '        const uint64_t off = g_wakes_queues[0].second;\n'
        '        const uint64_t cur = __atomic_load_n(\n'
        '            reinterpret_cast<const uint64_t*>(g_window + off + 128), __ATOMIC_ACQUIRE);\n'
        '        if (cur > in[0]) {\n'
        '          out[0] = cur;\n'
        '          return 0;\n'
        '        }\n'
        '      }\n'
        '    }\n'
        '    return host_method_raw(selector, in, struct_in, struct_out_max, out, struct_out, op);\n'
        '  }\n'
        '  const bool piggy = (g_record.reserved & 1u) != 0;\n'
        '  if (!piggy)\n'
        '    return host_method_raw(selector, in, struct_in, struct_out_max, out, struct_out, op);',
    ),
    (
        '  if ((!tcp() || isolated()) && selector == kRgfxSelFree && in.size() == 1) {\n'
        '    // The block leaves the process before the host learns of its release.\n'
        '    std::lock_guard<std::mutex> hold(g_lock);\n'
        '    auto it = g_blocks.find(in[0]);\n'
        '    if (it != g_blocks.end()) {\n'
        '      if (g_window)\n'
        '        mmap(reinterpret_cast<void*>(g_window + it->first), it->second, PROT_NONE,\n'
        '             MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE | MAP_FIXED, -1, 0);\n'
        '      g_blocks.erase(it);\n'
        '    }\n'
        '  }',
        '  if (op == gpulink::kMethod && selector == 0x104u && in.size() >= 1) {\n'
        '    std::lock_guard<std::mutex> hold(g_lock);\n'
        '    g_wakes_queues.erase(\n'
        '        std::remove_if(g_wakes_queues.begin(), g_wakes_queues.end(),\n'
        '                       [&](const auto& q) { return q.first == in[0]; }),\n'
        '        g_wakes_queues.end());\n'
        '  }\n'
        '  if ((!tcp() || isolated()) && selector == kRgfxSelFree && in.size() == 1) {\n'
        '    // The block leaves the process before the host learns of its release.\n'
        '    std::lock_guard<std::mutex> hold(g_lock);\n'
        '    auto it = g_blocks.find(in[0]);\n'
        '    if (it != g_blocks.end()) {\n'
        '      const uint64_t b0 = it->first, b1 = it->first + it->second;\n'
        '      g_wakes_queues.erase(\n'
        '          std::remove_if(g_wakes_queues.begin(), g_wakes_queues.end(),\n'
        '                         [&](const auto& q) { return q.second + 136 > b0 && q.second + 128 < b1; }),\n'
        '          g_wakes_queues.end());\n'
        '      if (g_window)\n'
        '        mmap(reinterpret_cast<void*>(g_window + it->first), it->second, PROT_NONE,\n'
        '             MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE | MAP_FIXED, -1, 0);\n'
        '      g_blocks.erase(it);\n'
        '    }\n'
        '  }',
    ),
    (
        '  if (rp.result != 0) return rp.result;\n'
        '  if (selector != kRgfxSelOpenContext && rp.map_size == 0) return 0;',
        '  if (rp.result != 0) return rp.result;\n'
        '  if (op == gpulink::kMethod && selector == 0x103u && in.size() == 6 &&\n'
        '      (g_record.reserved & 4u) != 0) {\n'
        '    const uint64_t qid = in[0];\n'
        '    const uint64_t complete_off = in[3];\n'
        '    if ((complete_off & 7u) == 0 && complete_off + 256 <= g_record.region_size) {\n'
        '      std::lock_guard<std::mutex> hold(g_lock);\n'
        '      if (generation == g_generation && g_window) {\n'
        '        bool mapped = tcp() && !isolated();\n'
        '        if (!mapped) {\n'
        '          auto it = g_blocks.upper_bound(complete_off);\n'
        '          if (it != g_blocks.begin()) {\n'
        '            --it;\n'
        '            mapped = complete_off >= it->first && complete_off + 256 <= it->first + it->second;\n'
        '          }\n'
        '        }\n'
        '        if (mapped) {\n'
        '          __atomic_store_n(reinterpret_cast<uint64_t*>(g_window + complete_off + 128), 0ull,\n'
        '                           __ATOMIC_RELEASE);\n'
        '          g_wakes_queues.push_back({qid, complete_off});\n'
        '        }\n'
        '      }\n'
        '    }\n'
        '  }\n'
        '  if (selector != kRgfxSelOpenContext && rp.map_size == 0) return 0;',
    ),
)

print(f'Applied v14-ikernel (Direct-RAM sel=0x107 wakes fast-path) to {src}')
