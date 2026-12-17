# SPDX-License-Identifier: GPL-3.0-or-later
"""Adapt the pinned Carryseed loader in the temporary Android build tree."""
import sys
from pathlib import Path
src = Path(sys.argv[1])
p = src / 'kernel/loader.cpp'
s = p.read_text()
def once(old, new):
    global s
    if s.count(old) != 1:
        raise ValueError(f'Carryseed loader needs review near {old}')
    s = s.replace(old, new)
once('namespace idroid::loader {', '''#include <sys/auxv.h>
#include "plain_forms.h"
namespace idroid { extern char g_exe_path[1024]; }
namespace idroid::loader {''')
# The standalone loader unmaps itself after handing off to in-cache dyld.
# The cache's writable segments are mapped privately at the same guest
# addresses in each process. Keep only the address and size, not the contents.
(src/'kernel/dyld-info.h').write_bytes(Path('dyld-info.h').read_bytes())
marker = '        uint32_t nsects = rd<uint32_t>(cmds + at + 64);'
once(marker, marker + '''
        if ((initprot & 1) && info.address == g_cache.dyld_mh)
          g_cache.dyld_info.note(cmds + at, len, g_cache.base, g_cache.size);''')
marker = 'void map_cache_file(const char* host_path, bool first) {'
once(marker, Path('cache-fast.inc').read_text() + '\n' + marker)
if '-ui' in src.name:
    s = '#define TABPHONE_UI_PREP 1\n' + s
    once('  size_t total_svc = 0, total_tpidr = 0;',
         '  size_t ui_count = 0;\n  size_t total_svc = 0, total_tpidr = 0;')
marker = '    vm::mark(cm.addr, cm.size, true);'
once(marker, marker + '\n    prepare_stub_mapping(cm);')
once('  size_t total_svc = 0, total_tpidr = 0;', '''  size_t total_svc = 0, total_tpidr = 0, translated = 0;
  const unsigned long caps = getauxval(AT_HWCAP);
  const plain_forms::Lacks lacks{!(caps & HWCAP_PACA), !(caps & HWCAP_LRCPC)};
  const bool boot = shared_boot() && (lacks.address_pac || lacks.rcpc);''')
once('    if (!do_svc && !do_tpidr) continue;', '''    const bool prepare = boot && (do_tpidr || frequent_library(name));
    if (!do_svc && !do_tpidr && !prepare) continue;''')
marker = '              uint32_t insn = w[i];'
once(marker, marker + '''
              if (prepare && ((insn & 0x3ffffc00u) == 0x38bfc000u ||
                              (insn & 0xffffffe0u) == 0xdac143e0u)) {
                if (const auto replacement = plain_forms::plain_form(insn, lacks)) {
                  word_patches.emplace_back(saddr + i * 4, replacement);
                  ++translated;
                  continue;
                }
              }''')
marker = '  patch_pages_words(word_patches);'
once(marker, marker + '''
  if (boot) logf("[ARM64] lowered %zu shared library instructions", translated);''')
if '-ui' in src.name:
    once('                  ++translated;', '''                  ++translated;
                  if (strstr(name, "/PrivateFrameworks/") ||
                      strstr(name, "/CoreGraphics.framework/")) ++ui_count;''')
    once(marker, marker + '''
  if (boot) logf("[ARM64] prepared %zu UI library instructions", ui_count);''')
if '-scalar' in src.name:
    marker = '// Builds a userspace fast-svc trampoline page'
    once(marker, Path('scalar.inc').read_text() + '\n' + marker)
    marker = '    std::vector<uint64_t> svc_sites;'
    once(marker, marker+'''
    const bool keyed = boot && !(caps & HWCAP_PACG) &&
      !strcmp(name, "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
    std::vector<std::pair<uint64_t, ScalarGate>> scalars;''')
    marker = '              uint32_t insn = w[i];'
    once(marker, marker+'''
              if (keyed && (insn & 0xffe0fc00u) == 0x9ac03000u) {
                if (auto gate = scalar_gate(insn)) scalars.emplace_back(saddr + i * 4, gate);
              }''')
    marker = '    if (!svc_sites.empty()) {'
    once(marker, '    scalar_sites(scalars, word_patches);\n'+marker)
    (src/'kernel/scalar.S').write_text(Path('scalar.S').read_text())
    with (src/'CMakeLists.txt').open('a') as f:
        f.write('\ntarget_sources(ikernel PRIVATE kernel/scalar.S)\n')
    compat = src/'kernel/isa_compat.cpp'
    impl = compat.read_text()
    assert impl.count('uint64_t generic_code(')==1
    impl = impl.replace('uint64_t generic_code(', '__attribute__((always_inline)) inline uint64_t generic_code(')
    impl += '''
namespace idroid::isa_compat {
extern "C" __attribute__((noinline, visibility("hidden")))
uint64_t lab_keyed_scalar(uint64_t a, uint64_t b) {
  return generic_code(a, b);
}
}
'''
    compat.write_text(impl)
if '-half' in src.name:
    marker = '// Builds a userspace fast-svc trampoline page'
    once(marker, Path('half.inc').read_text() + '\n' + marker)
    marker = '    if (!do_svc && !do_tpidr && !prepare) continue;'
    once(marker, '''    const bool half = shared_boot() && !(caps & (HWCAP_FPHP | HWCAP_ASIMDHP)) &&
      (!strcmp(name, "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics") ||
       !strcmp(name, "/System/Library/PrivateFrameworks/RenderBox.framework/RenderBox"));
    if (!do_svc && !do_tpidr && !prepare && !half) continue;
    std::vector<std::pair<uint64_t,uint32_t>> half_ops;''')
    marker = '              uint32_t insn = w[i];'
    once(marker, marker + '''
              if (half && half_site(insn)) half_ops.emplace_back(saddr + i * 4, insn);''')
    marker = '    if (!svc_sites.empty()) {'
    once(marker, '    half_sites(half_ops, word_patches);\n'+marker)
    (src/'kernel/half.S').write_text(Path('half.S').read_text())
    with (src/'CMakeLists.txt').open('a') as f:
        f.write('\ntarget_sources(ikernel PRIVATE kernel/half.S)\n')
p.write_text(s)
with (src / 'CMakeLists.txt').open('a') as f:
    f.write('\ntarget_compile_options(ikernel PRIVATE -march=armv8-a+lse)\n')
    f.write('target_compile_definitions(ikernel PRIVATE TABPHONE_HALF_RUN=1)\n')

if '-mach' in src.name:
    p = src/'kernel/commpage.cpp'
    s = p.read_text()
    marker = 'void update_fast_time(bool allow) {'
    once(marker, '''extern "C" uint64_t lab_clock_probe(void*);
static bool check_clock() {
  static_assert(kFrequency == 24000000 && kTimebaseNumer == 125 && kTimebaseDenom == 3);
  alignas(16) uint8_t scratch[256]{};
  for (int i = 0; i < 64; ++i) {
    const auto lo = absolute_time();
    const auto t = lab_clock_probe(scratch);
    if (t < lo || t > absolute_time()) return false;
  }
  logf("[ARM64] 64 monotonic clock comparisons passed");
  return true;
}

''' + marker)
    marker = '    else if (host_frequency == 19200000) mode = 2;'
    once(marker, marker + '''
    else if (host_frequency == 1000000000ULL) {
      static const bool verified = check_clock();
      if (verified) mode = 3;
    }''')
    p.write_text(s)
    p = src/'kernel/entry.S'
    s = p.read_text()
    marker = '    .globl idroid_fast_svc_entry'
    once(marker, Path('mach-clock.inc').read_text() + '\n' + marker)
    marker = '    cbz  w15, .Lfast_svc_slow\n    isb'
    once(marker, '''    cbz  w15, .Lfast_svc_slow
    sub w16, w15, #3
    cbnz w16, .Larch_counter
    LAB_CLOCK_NS .Lfast_svc_slow
    b .Lfast_time_add_base
.Larch_counter:
    isb''')
    p.write_text(s)

# Inside unkernel, do this before an extension creates its worker pool.
# setpriority here affects only the Linux guest. No timers are adjusted.
p = src / 'kernel/proc.cpp'
s = p.read_text()
once('#include <sys/prctl.h>', '#include <sys/prctl.h>\n#include <sys/resource.h>')
marker = '    log_program(base ? base + 1 : path_buf);'
once(marker, marker + '''
    const std::string_view program(base ? base + 1 : path_buf);
    const bool interactive = program == "SpringBoard" || program == "backboardd" ||
                             program == "runningboardd" || program == "chronod" ||
                             program == "posterboard" || strstr(path_buf, ".appex/");
    const bool support = program == "iconservicesagent" || program == "lsd" ||
                         program == "containermanagerd" || program == "cfprefsd" ||
                         program == "notifyd" || program == "logd";
    // Avoid inheriting a boost from a parent for unrelated services.
    const int priority = interactive ? -7 : support ? -4 : strstr(path_buf, ".app/") ? -5 : 0;
    if (setpriority(PRIO_PROCESS, 0, priority) != 0 && priority)
      ILOG(kLoad, "scheduling hint failed for %s", path_buf);''')
if '-icons' in src.name:
    # Let the icon service request GPU rendering. The rest keep the
    # caller's normal RenderBox policy. No changes to QuartzCore flags.
    marker='      if (!replaced) out[n++] = g_guest_env[i];'
    once(marker, """      if (!replaced && strcmp(g_guest_env[i], "RB_DISABLE_GPU=1") == 0) {
        const char* base = strrchr(gpath, '/');
        if (strcmp(base ? base + 1 : gpath, "iconservicesagent") == 0) {
          logf("[RenderBox] GPU eligible for iconservicesagent");
          continue;
        }
      }
""" + marker)
if '-foreground' in src.name:
    # Preserve the Linux scheduler's choice of CPU and all guest deadlines.
    # A critical poster or UI process competes with dozens of other widgets.
    i=s.index('    const bool interactive = program')
    j=s.index('    const bool support',i)
    s=s[:i]+"""    const bool ui = program == "SpringBoard" || program == "backboardd";
    const bool poster = program == "PosterBoard" || program == "CollectionsPoster";
    const bool urgent = program == "runningboardd" || program == "chronod";
    const bool extension = strstr(path_buf, ".appex/");
"""+s[j:]
    once('    const int priority = interactive ? -7 : support ? -4 : strstr(path_buf, ".app/") ? -5 : 0;',
         """    const int priority = ui ? -11 : poster ? -10 : urgent ? -7 : support ? -4 :
                         extension ? -5 : strstr(path_buf, ".app/") ? -8 : 0;""")
if '-latency' in src.name:
    once('#include <sys/resource.h>', '#include <sys/resource.h>\n#include <sys/syscall.h>')
    i=s.index('    const std::string_view program(base')
    j=s.index('ILOG(kLoad, "scheduling hint failed',i)
    s=s[:i]+Path('priority.inc').read_text().rstrip()+s[s.index(';',j)+1:]
p.write_text(s)

p = src / 'kernel/loader.h'
s = p.read_text()
once('#pragma once', '#pragma once\n#include "dyld-info.h"')
once('struct SharedCache {', 'struct SharedCache {\n  DyldInfo dyld_info;')
p.write_text(s)

p = src / 'kernel/mig.cpp'
s = p.read_text()
once('#include "mig.h"', '#include "mig.h"\n#include "loader.h"')
once('''    case 17:  // TASK_DYLD_INFO: all_image_info_addr, size, format (none registered)
      return cap < 5 ? cap : 5;''', '''    case 17:  // TASK_DYLD_INFO
      return ipc::pid_of_task(task) < 0 ? 0 : loader::g_cache.dyld_info.reply(out, cap);''')
p.write_text(s)
