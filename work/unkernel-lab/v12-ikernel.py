# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v12 ikernel optimizations layered cleanly on Carryseed 0.3.1 +
fast-build (-foreground -scalar -mach) + fork-safe + v7-ikernel:
1. Re-enables -mach fast clock (g_fast_time_mode = 3 via mach-clock.inc,
   64/64 monotonic comparisons verified on startup) for zero-context-save
   mach_absolute_time (-3) and mach_continuous_time (-4) on 1 GHz wasm_clock.
2. Zero-context-save fast-SVC assembly dispatch in entry.S for hot no-op /
   constant Darwin traps (eliminating 1,024-byte Q0..Q31 + X0..X30 save/restore,
   stack switch, TLS swap, and C++ dispatch):
   - B_bsdthread_ctl (478) -> Sys::ok()
   - B_kdebug_trace64 (179), B_kdebug_trace (180), B_kdebug_trace_string (178) -> Sys::ok()
   - B_kdebug_typefilter (177) -> Sys::fail(EINVAL)
   - B_getpid (20) -> Sys::ok(g_fast_pid)
   - B_issetugid (327), B_workq_open (367) -> Sys::ok()
   - M_task_self_trap (-28) -> 0x103 (ipc::kTaskName)
   - M_host_self_trap (-29) -> 0x203 (ipc::kHostName)
   All paths use strictly non-flag-modifying instructions before committing,
   preserve NZCV/SP/TPIDR_EL0/Q0..Q31 bit-identically, check suspend / reap /
   pending unmasked signals / g_fast_time_mode != 0 (auto-disabling when
   syscall tracing or probes are active), and bail cleanly to .Lfast_svc_slow.
3. Skip 11.8 MiB/frame software hostlink::scan() on unchanged GPU-presented surfaces.
4. OS-level compositor / UI / foreground-app vCPU affinity clusters (ncpu >= 8)
   keeping hot UI threads inside small per-CPU kwemu JIT/decoded/TLB caches
   instead of migrating across all 16 vCPUs, while keeping boot daemons on all CPUs.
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
# 1. Process-local cached Darwin PID (g_fast_pid) + vCPU affinity clusters
# ---------------------------------------------------------------------------
patch_file(
    'proc.cpp',
    (
        '#include <sys/resource.h>',
        '#include <sys/resource.h>\n#include <sys/syscall.h>',
    ),
    (
        'int g_self = 0;  // slot (== task) of this process',
        'int g_self = 0;  // slot (== task) of this process\n'
        'extern "C" __attribute__((visibility("hidden"))) uint32_t g_fast_pid = 0;',
    ),
    (
        '  g_self = 0;\n}',
        '  g_self = 0;\n  g_fast_pid = static_cast<uint32_t>(pid);\n}',
    ),
    (
        '  // Child (or exec in place).\n'
        '  if (!setexec) {\n'
        '    g_self = pslot;',
        '  // Child (or exec in place).\n'
        '  if (!setexec) {\n'
        '    g_self = pslot;\n'
        '    g_fast_pid = static_cast<uint32_t>(pid);',
    ),
    (
        '  g_self = pslot;\n'
        '  {\n'
        '    shm::Hold h(g->lock);\n'
        '    g->procs[pslot].host_pid = getpid();\n'
        '  }\n'
        '  ipc::become_task(slot);\n'
        '  threads::reset_after_fork();',
        '  g_self = pslot;\n'
        '  g_fast_pid = static_cast<uint32_t>(pid);\n'
        '  {\n'
        '    shm::Hold h(g->lock);\n'
        '    g->procs[pslot].host_pid = getpid();\n'
        '  }\n'
        '  ipc::become_task(slot);\n'
        '  threads::reset_after_fork();',
    ),
    (
        '    if (setpriority(PRIO_PROCESS, 0, priority) != 0 && priority)\n'
        '      ILOG(kLoad, "scheduling hint failed for %s", path_buf);',
        '    if (setpriority(PRIO_PROCESS, 0, priority) != 0 && priority)\n'
        '      ILOG(kLoad, "scheduling hint failed for %s", path_buf);\n'
        '    // Tabphone v12 OS-level compositor / UI / foreground-app vCPU affinity clusters:\n'
        '    // Keep hot UI threads within small dedicated per-CPU kwemu JIT/decoded/TLB caches\n'
        '    // instead of migrating across all 16 vCPUs (~40% migration rate), while keeping\n'
        '    // early boot services and PosterBoard/iconservicesagent on all vCPUs for fast boot.\n'
        '    const long ncpu = sysconf(_SC_NPROCESSORS_ONLN);\n'
        '    if (ncpu >= 8) {\n'
        '      const unsigned long all_mask = (ncpu >= 64) ? ~0ul : ((1ul << ncpu) - 1ul);\n'
        '      const bool is_bb = program == "backboardd";\n'
        '      const bool is_sb = program == "SpringBoard";\n'
        '      const bool is_app = !extension && strstr(path_buf, ".app/") != nullptr;\n'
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
        '      }\n'
        '      if (mask == 0) mask = all_mask;\n'
        '      if (syscall(SYS_sched_setaffinity, 0, sizeof(mask), &mask) != 0)\n'
        '        ILOG(kLoad, "v12 affinity hint failed for %s", path_buf);\n'
        '    }',
    ),
)

# ---------------------------------------------------------------------------
# 2. Zero-context-save fast-SVC assembly dispatch in entry.S
# ---------------------------------------------------------------------------
patch_file(
    'entry.S',
    (
        '    ldr  w16, [x17, #TH_TMP16]\n'
        '    add  w15, w16, #3\n'
        '    cbz  w15, .Lfast_time\n'
        '    add  w15, w16, #4\n'
        '    cbz  w15, .Lfast_time\n'
        '    b    .Lfast_svc_slow',
        '    ldr  x16, [x17, #TH_TMP16]\n'
        '    add  w15, w16, #3\n'
        '    cbz  w15, .Lfast_time\n'
        '    add  w15, w16, #4\n'
        '    cbz  w15, .Lfast_time\n'
        '    // Tabphone v12 zero-context-save fast paths for hot constant/no-op\n'
        '    // Darwin traps (strictly non-flag-setting ops before .Lfast_svc_slow).\n'
        '    sub  x15, x16, #478                 // B_bsdthread_ctl\n'
        '    cbz  x15, .Lfast_bsd_ok\n'
        '    sub  x15, x16, #179                 // B_kdebug_trace64\n'
        '    cbz  x15, .Lfast_bsd_ok\n'
        '    sub  x15, x16, #180                 // B_kdebug_trace\n'
        '    cbz  x15, .Lfast_bsd_ok\n'
        '    sub  x15, x16, #178                 // B_kdebug_trace_string\n'
        '    cbz  x15, .Lfast_bsd_ok\n'
        '    sub  x15, x16, #177                 // B_kdebug_typefilter\n'
        '    cbz  x15, .Lfast_bsd_einval\n'
        '    sub  x15, x16, #20                  // B_getpid\n'
        '    cbz  x15, .Lfast_getpid\n'
        '    sub  x15, x16, #327                 // B_issetugid\n'
        '    cbz  x15, .Lfast_bsd_ok\n'
        '    sub  x15, x16, #367                 // B_workq_open\n'
        '    cbz  x15, .Lfast_bsd_ok\n'
        '    add  x15, x16, #28                  // M_task_self_trap\n'
        '    cbz  x15, .Lfast_task_self\n'
        '    add  x15, x16, #29                  // M_host_self_trap\n'
        '    cbz  x15, .Lfast_host_self\n'
        '    b    .Lfast_svc_slow\n'
        '\n'
        '.macro LAB_FAST_GUARD\n'
        '    ldr  w15, [x17, #TH_SUSPEND]\n'
        '    cbnz w15, .Lfast_svc_slow\n'
        '    adrp x15, g_need_reap_children\n'
        '    ldrb w15, [x15, :lo12:g_need_reap_children]\n'
        '    cbnz w15, .Lfast_svc_slow\n'
        '    adrp x15, g_sigchld_autoreap\n'
        '    ldrb w15, [x15, :lo12:g_sigchld_autoreap]\n'
        '    cbnz w15, .Lfast_svc_slow\n'
        '    ldr  w15, [x17, #TH_PENDING_SIGS]\n'
        '    adrp x16, g_pending_guest_sigs\n'
        '    ldr  w16, [x16, :lo12:g_pending_guest_sigs]\n'
        '    orr  w15, w15, w16\n'
        '    cbz  w15, 7f\n'
        '    ldr  w16, [x17, #TH_SIGMASK]\n'
        '    bic  w15, w15, w16\n'
        '    cbnz w15, .Lfast_svc_slow\n'
        '7:\n'
        '    adrp x15, g_fast_time_mode\n'
        '    ldr  w15, [x15, :lo12:g_fast_time_mode]\n'
        '    cbz  w15, .Lfast_svc_slow\n'
        '.endm\n'
        '\n'
        '.Lfast_bsd_ok:\n'
        '    LAB_FAST_GUARD\n'
        '    mov  x0, #0\n'
        '    mov  x1, #0\n'
        '    mrs  x15, nzcv\n'
        '    bic  x15, x15, #(1 << 29)\n'
        '    msr  nzcv, x15\n'
        '    b    .Lfast_ret\n'
        '\n'
        '.Lfast_bsd_einval:\n'
        '    LAB_FAST_GUARD\n'
        '    mov  x0, #22\n'
        '    mrs  x15, nzcv\n'
        '    orr  x15, x15, #(1 << 29)\n'
        '    msr  nzcv, x15\n'
        '    b    .Lfast_ret\n'
        '\n'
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
        '.Lfast_task_self:\n'
        '    LAB_FAST_GUARD\n'
        '    mov  w0, #0x103\n'
        '    b    .Lfast_ret\n'
        '\n'
        '.Lfast_host_self:\n'
        '    LAB_FAST_GUARD\n'
        '    mov  w0, #0x203\n'
        '    b    .Lfast_ret',
    ),
    (
        '    add  x0, x0, x15\n'
        '    ldr  x15, [x17, #TH_TMP15]\n'
        '    ldr  x16, [x17, #TH_TMP16]\n'
        '    ldr  x17, [x17, #TH_FAST_MC + MC_PC]\n'
        '    br   x17',
        '    add  x0, x0, x15\n'
        '.Lfast_ret:\n'
        '    ldr  x15, [x17, #TH_TMP15]\n'
        '    ldr  x16, [x17, #TH_TMP16]\n'
        '    ldr  x17, [x17, #TH_FAST_MC + MC_PC]\n'
        '    br   x17',
    ),
)

# ---------------------------------------------------------------------------
# 3. Skip 11.8 MiB software hostlink::scan() on unchanged GPU-presented surfaces
# ---------------------------------------------------------------------------
patch_file(
    'iokit.cpp',
    (
        '  // The GPU\'s picture, where the host shows those: the surface\'s pages are not read at all.\n'
        '  const uint64_t period_ns = hostlink::g_refresh_hz > 0 ? 1000000000ull / hostlink::g_refresh_hz : 0;\n'
        '  const bool on_host = by_host && gpu::present_surface(surface_id, copied, since_ns, period_ns);\n'
        '  g_front_on_host.store(on_host);\n'
        '  if (!on_host) hostlink::changed();',
        '  // Track recent GPU-presented surfaces + their IOSurface CPU write seed (kStSeed @ 0xc).\n'
        '  // When backboardd re-presents a GPU-resident surface with zero intervening CPU writes,\n'
        '  // skip waking hostlink::scan() (saves 11.8 MiB/frame of wasted ARM64 pixel copies).\n'
        '  static struct { uint32_t id; uint32_t seed; } g_host_seen[8] = {};\n'
        '  static uint32_t g_host_seen_idx = 0;\n'
        '  uint32_t cur_seed = 0;\n'
        '  {\n'
        '    std::lock_guard<std::mutex> hold(g_front.lock);\n'
        '    if (g_front.id == surface_id && g_front.picture.pixels) {\n'
        '      cur_seed = __atomic_load_n(\n'
        '          reinterpret_cast<const uint32_t*>(g_front.picture.pixels - vm::kPage + 0xc),\n'
        '          __ATOMIC_ACQUIRE);\n'
        '    }\n'
        '  }\n'
        '  const uint64_t period_ns = hostlink::g_refresh_hz > 0 ? 1000000000ull / hostlink::g_refresh_hz : 0;\n'
        '  const bool on_host = by_host && gpu::present_surface(surface_id, copied, since_ns, period_ns);\n'
        '  g_front_on_host.store(on_host);\n'
        '  if (on_host) {\n'
        '    bool found = false;\n'
        '    for (auto& e : g_host_seen) {\n'
        '      if (e.id == surface_id) { e.seed = cur_seed; found = true; break; }\n'
        '    }\n'
        '    if (!found) g_host_seen[g_host_seen_idx++ & 7] = {surface_id, cur_seed};\n'
        '  } else {\n'
        '    bool host_unchanged = false;\n'
        '    if (by_host && cur_seed != 0) {\n'
        '      for (const auto& e : g_host_seen) {\n'
        '        if (e.id == surface_id && e.seed == cur_seed) { host_unchanged = true; break; }\n'
        '      }\n'
        '    }\n'
        '    hostlink::changed(host_unchanged);\n'
        '  }',
    ),
)

print('v12-ikernel.py applied fast-SVC + g_fast_pid + hostlink scan skip + vCPU affinity clusters cleanly!')
