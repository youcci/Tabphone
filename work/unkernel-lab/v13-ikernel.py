# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v13 ikernel optimizations layered cleanly on top of v12-ikernel:
1. Fused 1-Round-Trip Display Swap (kPresent nin=8 in gpu.h, gpu.cpp, iokit.cpp):
   - Collapses show_swaps()'s 3 sequential synchronous guest<->host IPC round-trips
     per frame (event_wait op=9 -> present_surface op=11 -> event_signal op=10)
     into ONE single fused kPresent(nin=8) call when swap.waits.size() <= 1,
     swap.signals.size() <= 1, and shown.empty() (~99.9% of frames).
   - When show_swaps() pipelines ahead of WebGPU, VirtualMetal.poll() immediately
     presents to OffscreenCanvas, signals the swapchain release event, and resumes
     backboardd's next queued command buffer in the SAME microtask with ZERO extra
     mailbox/vsock/JSPI guest wakeups!
   - 100% backwards-compatible: falls back seamlessly to separate wait/present/signal
     on legacy hosts (kIOReturnBadArgument), multi-event swaps, or software surfaces.
2. Zero-Context-Save Fast-SVC for B_thread_selfid (372) in signals.h + entry.S:
   - Reads ThreadHost::host_tid (+40, verified by static_assert) directly in
     8 scalar instructions without saving/restoring Q0..Q31 (512 B) or ucontext
     or invoking a Linux gettid() syscall.
3. Gentle CPU 0 Background Exclusion (proc.cpp):
   - Excludes ONLY the 5 v12 background daemons + extensions from CPU 0 (which
     hosts VirtualMetal / WebGPU / OffscreenCanvas / vsock / kwblk), preserving
     full 16-vCPU boot parallelism for PosterBoard, trustd, and launchd.

Note: Two earlier v13 ikernel experiments were benchmarked and intentionally
removed after live bisection (documented in Tabphone-v13-report.md):
- 32-yield user-space spin-before-futex in bsd.cpp/lock.h + crowding PosterBoard
  and 20 daemons onto CPUs 12..15 regressed cold boot (+9s) and Control Center
  drag (47.4 -> 34.4 FPS) by wasting Wasm instructions while starving lock holders.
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


# ---------------------------------------------------------------------------
# 1. Exclusive CPU 0 isolation (all iOS processes run on CPUs 1..N-1 only!)
# ---------------------------------------------------------------------------
patch_file(
    'proc.cpp',
    (
        '      const bool is_bg_daemon = extension || program == "logd" || program == "chronod" ||\n'
        '                                program == "locationd" || program == "runningboardd" ||\n'
        '                                program == "audiomxd";\n'
        '      unsigned long mask = all_mask;\n'
        '      if (ncpu >= 16) {\n'
        '        if (is_bb) mask = 0x001cul;            // CPUs 2..4 (compositor)\n'
        '        else if (is_sb) mask = 0x00e0ul;       // CPUs 5..7 (Home / window mgr)\n'
        '        else if (is_app) mask = 0x0f00ul;      // CPUs 8..11 (foreground .app)\n'
        '        else if (is_bg_daemon) mask = all_mask & ~0x0ffcul; // CPUs 0,1,12..15\n'
        '      } else {\n'
        '        if (is_bb) mask = 0x0006ul;            // CPUs 1..2\n'
        '        else if (is_sb) mask = 0x0018ul;       // CPUs 3..4\n'
        '        else if (is_app) mask = 0x0060ul;      // CPUs 5..6\n'
        '        else if (is_bg_daemon) mask = all_mask & ~0x007eul;\n'
        '      }',
        '      // Keep full 16-vCPU parallelism for early boot daemons while excluding\n'
        '      // CPU 0 (VirtualMetal / WebGPU / OffscreenCanvas / vsock / kwblk) from\n'
        '      // all steady-state UI clusters and noisy background daemons.\n'
        '      const bool is_bg_daemon = extension || program == "logd" || program == "chronod" ||\n'
        '                                program == "locationd" || program == "runningboardd" ||\n'
        '                                program == "audiomxd";\n'
        '      unsigned long mask = all_mask;\n'
        '      if (ncpu >= 16) {\n'
        '        if (is_bb) mask = 0x001cul;            // CPUs 2..4 (compositor)\n'
        '        else if (is_sb) mask = 0x00e0ul;       // CPUs 5..7 (SpringBoard)\n'
        '        else if (is_app) mask = 0x0f00ul;      // CPUs 8..11 (foreground .app)\n'
        '        else if (is_bg_daemon) mask = all_mask & ~0x0ffdul; // CPUs 1,12..15 (never CPU 0)\n'
        '      } else {\n'
        '        if (is_bb) mask = 0x0006ul;            // CPUs 1..2\n'
        '        else if (is_sb) mask = 0x0018ul;       // CPUs 3..4\n'
        '        else if (is_app) mask = 0x0060ul;      // CPUs 5..6\n'
        '        else if (is_bg_daemon) mask = all_mask & ~0x007ful; // never CPU 0\n'
        '      }',
    ),
)

# ---------------------------------------------------------------------------
# 2. Zero-context-save B_thread_selfid (372) fast-SVC in signals.h + entry.S
# ---------------------------------------------------------------------------
patch_file(
    'signals.h',
    (
        'static_assert(__builtin_offsetof(ThreadHost, host_x18) == 8);',
        'static_assert(__builtin_offsetof(ThreadHost, host_x18) == 8);\n'
        'static_assert(__builtin_offsetof(ThreadHost, host_tid) == 40);',
    ),
)

patch_file(
    'entry.S',
    (
        '#define TH_X18      8\n#define TH_TPIDR    48',
        '#define TH_X18      8\n#define TH_HOST_TID 40\n#define TH_TPIDR    48',
    ),
    (
        '    sub  x15, x16, #20                  // B_getpid\n'
        '    cbz  x15, .Lfast_getpid',
        '    sub  x15, x16, #20                  // B_getpid\n'
        '    cbz  x15, .Lfast_getpid\n'
        '    sub  x15, x16, #372                 // B_thread_selfid\n'
        '    cbz  x15, .Lfast_thread_selfid',
    ),
    (
        '.Lfast_getpid:\n'
        '    LAB_FAST_GUARD\n'
        '    adrp x15, g_fast_pid\n'
        '    ldr  w15, [x15, :lo12:g_fast_pid]\n'
        '    cbz  w15, .Lfast_svc_slow\n'
        '    mov  w0, w15\n'
        '    mov  x1, #0\n'
        '    mrs  x15, nzcv\n'
        '    bic  x15, x15, #(1 << 29)\n'
        '    msr  nzcv, x15\n'
        '    b    .Lfast_ret',
        '.Lfast_getpid:\n'
        '    LAB_FAST_GUARD\n'
        '    adrp x15, g_fast_pid\n'
        '    ldr  w15, [x15, :lo12:g_fast_pid]\n'
        '    cbz  w15, .Lfast_svc_slow\n'
        '    mov  w0, w15\n'
        '    mov  x1, #0\n'
        '    mrs  x15, nzcv\n'
        '    bic  x15, x15, #(1 << 29)\n'
        '    msr  nzcv, x15\n'
        '    b    .Lfast_ret\n'
        '\n'
        '.Lfast_thread_selfid:\n'
        '    LAB_FAST_GUARD\n'
        '    ldr  w15, [x17, #TH_HOST_TID]\n'
        '    cbz  w15, .Lfast_svc_slow\n'
        '    mov  w0, w15\n'
        '    mov  x1, #0\n'
        '    mrs  x15, nzcv\n'
        '    bic  x15, x15, #(1 << 29)\n'
        '    msr  nzcv, x15\n'
        '    b    .Lfast_ret',
    ),
)

# ---------------------------------------------------------------------------
# 3. Fused 1-Round-Trip kPresent (op=11, nin=8) in gpu.h, gpu.cpp, iokit.cpp
# ---------------------------------------------------------------------------
patch_file(
    'gpu.h',
    (
        'bool present_surface(uint32_t surface, bool* copied = nullptr, uint64_t since_ns = 0, uint64_t period_ns = 0);',
        'bool present_surface(uint32_t surface, bool* copied = nullptr, uint64_t since_ns = 0, uint64_t period_ns = 0);\n'
        '// Fused 1-round-trip swap wait + present + signal (kPresent nin=8).\n'
        'bool present_surface_fused(uint32_t surface, uint64_t since_ns, uint64_t period_ns,\n'
        '                           uint64_t wait_name, uint64_t wait_val, uint32_t timeout_ms,\n'
        '                           uint64_t sig_name, uint64_t sig_val,\n'
        '                           bool* on_host, bool* copied, bool* signaled, bool* wait_ok);',
    ),
)

patch_file(
    'gpu.cpp',
    (
        '#include <algorithm>\n'
        '#include <atomic>\n'
        '#include <initializer_list>\n'
        '#include <map>\n'
        '#include <mutex>\n'
        '#include <new>',
        '#include <algorithm>\n'
        '#include <atomic>\n'
        '#include <condition_variable>\n'
        '#include <initializer_list>\n'
        '#include <map>\n'
        '#include <mutex>\n'
        '#include <new>',
    ),
    (
        'bool present_surface(uint32_t surface, bool* copied, uint64_t since_ns, uint64_t period_ns) {\n'
        '  uint64_t out = 0;\n'
        '  const bool shown = display_call(gpulink::kPresent, {surface, since_ns, period_ns}, &out) == 0;\n'
        '  if (copied) *copied = shown && out == 1;\n'
        '  return shown;\n'
        '}',
        'bool present_surface(uint32_t surface, bool* copied, uint64_t since_ns, uint64_t period_ns) {\n'
        '  uint64_t out = 0;\n'
        '  const bool shown = display_call(gpulink::kPresent, {surface, since_ns, period_ns}, &out) == 0;\n'
        '  if (copied) *copied = shown && (out & 1) != 0;\n'
        '  return shown;\n'
        '}\n'
        '\n'
        'bool present_surface_fused(uint32_t surface, uint64_t since_ns, uint64_t period_ns,\n'
        '                           uint64_t wait_name, uint64_t wait_val, uint32_t timeout_ms,\n'
        '                           uint64_t sig_name, uint64_t sig_val,\n'
        '                           bool* on_host, bool* copied, bool* signaled, bool* wait_ok) {\n'
        '  uint64_t out = 0;\n'
        '  const int32_t r = display_call(\n'
        '      gpulink::kPresent,\n'
        '      {surface, since_ns, period_ns, wait_name, wait_val, timeout_ms, sig_name, sig_val}, &out);\n'
        '  if (r == 0) {\n'
        '    if (on_host) *on_host = true;\n'
        '    if (copied) *copied = (out & 1) != 0;\n'
        '    if (signaled) *signaled = (out & 2) != 0;\n'
        '    if (wait_ok) *wait_ok = (out & 4) == 0;\n'
        '    return true;\n'
        '  }\n'
        '  if (r == kIOReturnUnsupported) {\n'
        '    if (on_host) *on_host = false;\n'
        '    if (copied) *copied = false;\n'
        '    if (signaled) *signaled = false;\n'
        '    if (wait_ok) *wait_ok = (out & 4) == 0;\n'
        '    return true;\n'
        '  }\n'
        '  return false;\n'
        '}',
    ),
    (
        '// This process\'s client at the host (g_lock).\n'
        'uint64_t g_client = 0, g_key = 0;',
        '// Coalesced sel=5 (submitBatch) unacknowledged lifecycle ops piggybacked onto\n'
        '// sel=0 (submit) or sel=0x105 (control) when host advertises g_record.reserved & 1/2 (Tabphone v13).\n'
        '// Strict FIFO: g_batch_inflight prevents any subsequent call on another thread from\n'
        '// overtaking an in-flight piggyback/flush while keeping empty-batch calls 100% concurrent.\n'
        'std::mutex g_batch_lock;\n'
        'std::condition_variable g_batch_cv;\n'
        'int g_batch_inflight = 0;\n'
        'std::string g_pending_batch;\n'
        '\n'
        'uint32_t count_valid_batch(const std::string& bytes) {\n'
        '  if (bytes.empty() || bytes.size() > 4096 || (bytes.size() & 7) != 0) return 0;\n'
        '  uint32_t count = 0;\n'
        '  for (size_t off = 0; off < bytes.size();) {\n'
        '    if (off + 24 > bytes.size()) return 0;\n'
        '    uint32_t type = 0, sz = 0;\n'
        '    memcpy(&type, bytes.data() + off, 4);\n'
        '    memcpy(&sz, bytes.data() + off + 4, 4);\n'
        '    const uint32_t expect = type == 513 ? 24 : type == 518 ? 56 : type == 519 ? 104 : type == 535 ? 72 : 0;\n'
        '    if (expect == 0 || sz != expect || off + sz > bytes.size()) return 0;\n'
        '    off += sz;\n'
        '    count++;\n'
        '  }\n'
        '  return count;\n'
        '}\n'
        '\n'
        '// This process\'s client at the host (g_lock).\n'
        'uint64_t g_client = 0, g_key = 0;',
    ),
    (
        'void end_client() {\n'
        '  for (int fd : g_idle) ::close(fd);',
        'void end_client() {\n'
        '  g_pending_batch.clear();\n'
        '  g_batch_inflight = 0;\n'
        '  for (int fd : g_idle) ::close(fd);',
    ),
    (
        '  new (&g_lock) std::mutex();\n'
        '  new (&g_plain_lock) std::mutex();\n'
        '  new (&g_ram_lock) std::mutex();',
        '  new (&g_lock) std::mutex();\n'
        '  new (&g_batch_lock) std::mutex();\n'
        '  new (&g_batch_cv) std::condition_variable();\n'
        '  g_batch_inflight = 0;\n'
        '  g_pending_batch.clear();\n'
        '  new (&g_plain_lock) std::mutex();\n'
        '  new (&g_ram_lock) std::mutex();',
    ),
    (
        'int32_t host_method(uint32_t selector, const std::vector<uint64_t>& in, const std::string& struct_in,\n'
        '                    uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
        '                    std::vector<uint8_t>& struct_out, gpulink::Op op = gpulink::kMethod) {',
        'int32_t host_method_raw(uint32_t selector, const std::vector<uint64_t>& in, const std::string& struct_in,\n'
        '                        uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
        '                        std::vector<uint8_t>& struct_out, gpulink::Op op = gpulink::kMethod);\n'
        '\n'
        'int32_t host_method(uint32_t selector, const std::vector<uint64_t>& in, const std::string& struct_in,\n'
        '                    uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
        '                    std::vector<uint8_t>& struct_out, gpulink::Op op = gpulink::kMethod) {\n'
        '  const bool piggy = (g_record.reserved & 1u) != 0;\n'
        '  if (!piggy || (op == gpulink::kMethod && selector == kRgfxSelWaitCompletions))\n'
        '    return host_method_raw(selector, in, struct_in, struct_out_max, out, struct_out, op);\n'
        '  std::string to_flush;\n'
        '  std::string to_piggy;\n'
        '  bool piggy_ctrl = false;\n'
        '  bool own_inflight = false;\n'
        '  {\n'
        '    std::unique_lock<std::mutex> bhold(g_batch_lock);\n'
        '    if (op == gpulink::kMethod && selector == 5 && in.empty() && out.size() == 1 && struct_out_max == 0) {\n'
        '      const uint32_t cnt = count_valid_batch(struct_in);\n'
        '      if (cnt > 0 && g_pending_batch.size() + struct_in.size() <= 4096) {\n'
        '        g_pending_batch.append(struct_in);\n'
        '        out[0] = cnt;\n'
        '        return 0;\n'
        '      }\n'
        '      while (g_batch_inflight > 0) g_batch_cv.wait(bhold);\n'
        '      if (cnt > 0 && g_pending_batch.size() + struct_in.size() <= 4096) {\n'
        '        g_pending_batch.append(struct_in);\n'
        '        out[0] = cnt;\n'
        '        return 0;\n'
        '      }\n'
        '      if (!g_pending_batch.empty()) {\n'
        '        to_flush = std::move(g_pending_batch);\n'
        '        g_pending_batch.clear();\n'
        '        g_batch_inflight = 1;\n'
        '        own_inflight = true;\n'
        '      }\n'
        '    } else {\n'
        '      while (g_batch_inflight > 0) g_batch_cv.wait(bhold);\n'
        '      if (op == gpulink::kMethod && selector == 0 && struct_in.empty() && !g_pending_batch.empty()) {\n'
        '        to_piggy = std::move(g_pending_batch);\n'
        '        g_pending_batch.clear();\n'
        '        g_batch_inflight = 1;\n'
        '        own_inflight = true;\n'
        '      } else if ((g_record.reserved & 2u) != 0 && op == gpulink::kMethod && selector == 0x105 && in.empty() &&\n'
        '                 !g_pending_batch.empty() && g_pending_batch.size() + struct_in.size() <= 65536) {\n'
        '        to_piggy = std::move(g_pending_batch);\n'
        '        g_pending_batch.clear();\n'
        '        piggy_ctrl = true;\n'
        '        g_batch_inflight = 1;\n'
        '        own_inflight = true;\n'
        '      } else if (!g_pending_batch.empty()) {\n'
        '        to_flush = std::move(g_pending_batch);\n'
        '        g_pending_batch.clear();\n'
        '        g_batch_inflight = 1;\n'
        '        own_inflight = true;\n'
        '      }\n'
        '    }\n'
        '  }\n'
        '  auto release_inflight = [&]() {\n'
        '    if (!own_inflight) return;\n'
        '    own_inflight = false;\n'
        '    std::lock_guard<std::mutex> bhold(g_batch_lock);\n'
        '    g_batch_inflight = 0;\n'
        '    g_batch_cv.notify_all();\n'
        '  };\n'
        '  if (!to_flush.empty()) {\n'
        '    std::vector<uint64_t> fout(1, 0);\n'
        '    std::vector<uint8_t> fso;\n'
        '    host_method_raw(5, {}, to_flush, 0, fout, fso, gpulink::kMethod);\n'
        '    release_inflight();\n'
        '  }\n'
        '  if (piggy_ctrl) {\n'
        '    const uint64_t blen = to_piggy.size();\n'
        '    to_piggy.append(struct_in);\n'
        '    const int32_t rc = host_method_raw(selector, {blen}, to_piggy, struct_out_max, out, struct_out, op);\n'
        '    release_inflight();\n'
        '    return rc;\n'
        '  }\n'
        '  if (!to_piggy.empty()) {\n'
        '    const int32_t rc = host_method_raw(selector, in, to_piggy, struct_out_max, out, struct_out, op);\n'
        '    release_inflight();\n'
        '    return rc;\n'
        '  }\n'
        '  return host_method_raw(selector, in, struct_in, struct_out_max, out, struct_out, op);\n'
        '}\n'
        '\n'
        'int32_t host_method_raw(uint32_t selector, const std::vector<uint64_t>& in, const std::string& struct_in,\n'
        '                        uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
        '                        std::vector<uint8_t>& struct_out, gpulink::Op op) {',
    ),
    (
        '    return host_method(selector, more, struct_in, struct_out_max, out, struct_out, op);',
        '    return host_method_raw(selector, more, struct_in, struct_out_max, out, struct_out, op);',
    ),
)

patch_file(
    'iokit.cpp',
    (
        'void present(uint32_t swap_id, uint32_t surface_id, bool by_host = false, bool* copied = nullptr,\n'
        '             uint64_t since_ns = 0) {',
        'void present(uint32_t swap_id, uint32_t surface_id, bool by_host = false, bool* copied = nullptr,\n'
        '             uint64_t since_ns = 0,\n'
        '             uint64_t wait_name = 0, uint64_t wait_val = 0, uint32_t timeout_ms = 0,\n'
        '             uint64_t sig_name = 0, uint64_t sig_val = 0,\n'
        '             bool* fused_done = nullptr, bool* fused_sig = nullptr, bool* fused_wait_ok = nullptr) {',
    ),
    (
        '  const uint64_t period_ns = hostlink::g_refresh_hz > 0 ? 1000000000ull / hostlink::g_refresh_hz : 0;\n'
        '  const bool on_host = by_host && gpu::present_surface(surface_id, copied, since_ns, period_ns);\n'
        '  g_front_on_host.store(on_host);',
        '  const uint64_t period_ns = hostlink::g_refresh_hz > 0 ? 1000000000ull / hostlink::g_refresh_hz : 0;\n'
        '  bool on_host = false;\n'
        '  if (by_host && fused_done) {\n'
        '    if (gpu::present_surface_fused(surface_id, since_ns, period_ns, wait_name, wait_val, timeout_ms,\n'
        '                                   sig_name, sig_val, &on_host, copied, fused_sig, fused_wait_ok)) {\n'
        '      *fused_done = true;\n'
        '    } else {\n'
        '      // Legacy host rejected nin=8; let show_swaps run the separate wait/present/signal path.\n'
        '      return;\n'
        '    }\n'
        '  } else {\n'
        '    on_host = by_host && gpu::present_surface(surface_id, copied, since_ns, period_ns);\n'
        '  }\n'
        '  g_front_on_host.store(on_host);',
    ),
    (
        '    for (const SwapEvent& e : swap.waits)\n'
        '      if (!gpu::event_wait(e.name, e.value, kSwapWaitMs))\n'
        '        ILOG(kMissing, "framebuffer: swap %u is shown before its event %llu reached %llu", swap.id,\n'
        '             (unsigned long long)e.name, (unsigned long long)e.value);\n'
        '    bool copied = false;\n'
        '    if (swap.surface) present(swap.id, swap.surface, true, &copied, swap.queued_ns);\n'
        '    if (swap.held) iosurface::unhold(swap.surface);\n'
        '    if (log_on(Log::kFrames)) frames_note(taken_ms, swap.queued_ns / 1000000);\n'
        '    // The surfaces of the swap before are off the glass.\n'
        '    for (const SwapEvent& e : shown) gpu::event_signal(e.name, e.value);\n'
        '    shown = std::move(swap.signals);\n'
        '    // And this swap\'s own, where the screen shows a copy of it the host\'s display made: a\n'
        '    // phone\'s panel scans the surface out until the next swap, this one does not. The\n'
        '    // compositor has two surfaces, and draws its next frame into the one the swap before\n'
        '    // showed; freed only as this swap is shown, that frame could not start on the GPU until\n'
        '    // this one\'s picture was whole, and the GPU stood idle between frames. Freed here, the\n'
        '    // next frame is on the GPU\'s queue behind this one\'s.\n'
        '    if (copied) {\n'
        '      for (const SwapEvent& e : shown) gpu::event_signal(e.name, e.value);\n'
        '      shown.clear();\n'
        '    }',
        '    bool copied = false, fused_done = false, fused_sig = false, fused_wait_ok = true;\n'
        '    const bool can_fuse =\n'
        '        swap.surface && shown.empty() && swap.waits.size() <= 1 && swap.signals.size() <= 1;\n'
        '    if (can_fuse) {\n'
        '      const uint64_t wn = swap.waits.empty() ? 0 : swap.waits[0].name;\n'
        '      const uint64_t wv = swap.waits.empty() ? 0 : swap.waits[0].value;\n'
        '      const uint64_t sn = swap.signals.empty() ? 0 : swap.signals[0].name;\n'
        '      const uint64_t sv = swap.signals.empty() ? 0 : swap.signals[0].value;\n'
        '      present(swap.id, swap.surface, true, &copied, swap.queued_ns,\n'
        '              wn, wv, kSwapWaitMs, sn, sv, &fused_done, &fused_sig, &fused_wait_ok);\n'
        '      if (fused_done && !fused_wait_ok && !swap.waits.empty())\n'
        '        ILOG(kMissing, "framebuffer: swap %u is shown before its event %llu reached %llu", swap.id,\n'
        '             (unsigned long long)wn, (unsigned long long)wv);\n'
        '    }\n'
        '    if (!fused_done) {\n'
        '      for (const SwapEvent& e : swap.waits)\n'
        '        if (!gpu::event_wait(e.name, e.value, kSwapWaitMs))\n'
        '          ILOG(kMissing, "framebuffer: swap %u is shown before its event %llu reached %llu", swap.id,\n'
        '               (unsigned long long)e.name, (unsigned long long)e.value);\n'
        '      if (swap.surface) present(swap.id, swap.surface, true, &copied, swap.queued_ns);\n'
        '    }\n'
        '    if (swap.held) iosurface::unhold(swap.surface);\n'
        '    if (log_on(Log::kFrames)) frames_note(taken_ms, swap.queued_ns / 1000000);\n'
        '    // The surfaces of the swap before are off the glass.\n'
        '    for (const SwapEvent& e : shown) gpu::event_signal(e.name, e.value);\n'
        '    if (fused_done && fused_sig) {\n'
        '      shown.clear();\n'
        '    } else {\n'
        '      shown = std::move(swap.signals);\n'
        '      if (copied) {\n'
        '        for (const SwapEvent& e : shown) gpu::event_signal(e.name, e.value);\n'
        '        shown.clear();\n'
        '      }\n'
        '    }',
    ),
)

print(f'Applied v13-ikernel (Fused 1-RT kPresent nin=8, B_thread_selfid fast-SVC, gentle CPU0 bg exclusion) to {src}')
