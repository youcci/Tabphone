# SPDX-License-Identifier: GPL-3.0-or-later
"""Eliminate multi-threaded fork() deadlocks in the staged Carryseed 0.3.1 tree.

In Android Bionic static libc, fork() registers pthread_atfork handlers for
arc4random and scudo (malloc), but NOT for stdio's global FILE pool mutex
(__sfp_lock). Because ikernel forks multi-threaded guest processes (such as
launchd, whose poll_children() watcher calls fopen("/proc/meminfo", "r")) and
stays in the forked host process without host execve(), any child that later
calls fopen() or sysconf(_SC_NPROCESSORS_CONF) (which in Bionic calls fopen64
on /sys/devices/system/cpu/possible inside commpage::install()) deadlocks
permanently on __sfp_lock if another parent thread held it during fork().

This patch:
1. Caches host CPU count once at static initialization (single-threaded, before
   any guest threads or forks exist) and exposes commpage::ncpu().
2. Replaces runtime fopen() calls across ikernel with direct POSIX
   open()/read()/write()/close() so ikernel never acquires Bionic's __sfp_lock
   during multi-threaded operation or after fork().
3. Protects codesign's g_sig_mu across fork_guest(), and resets remaining
   process-local mutexes (iokit g_hid_lock, vm g_share_lock, gpu note_lock)
   after fork.
"""
import sys
from pathlib import Path

src = Path(sys.argv[1])
kernel = src / 'kernel'


def patch_file(name, *edits):
    p = kernel / name
    s = p.read_text()
    for old, new in edits:
        if s.count(old) != 1:
            raise ValueError(f'{name}: expected 1 match for {old!r}, got {s.count(old)}')
        s = s.replace(old, new)
    p.write_text(s)


# 1. commpage.h / commpage.cpp: cache ncpu once before any threads/forks exist.
patch_file(
    'commpage.h',
    ('uint64_t frequency();', 'uint64_t frequency();\nint ncpu();'),
)

patch_file(
    'commpage.cpp',
    (
        'const uint64_t boot_counter = cntvct();',
        'const uint64_t boot_counter = cntvct();\n'
        'const int host_ncpu = []() {\n'
        '  long n = sysconf(_SC_NPROCESSORS_CONF);\n'
        '  return n > 0 ? static_cast<int>(n) : 1;\n'
        '}();',
    ),
    (
        'uint64_t frequency() { return kFrequency; }',
        'uint64_t frequency() { return kFrequency; }\nint ncpu() { return host_ncpu; }',
    ),
    (
        '  int ncpu = static_cast<int>(sysconf(_SC_NPROCESSORS_CONF));',
        '  int ncpu = host_ncpu;',
    ),
)

# 2. bsd_sysctl.cpp: use cached commpage::ncpu() instead of sysconf(_SC_NPROCESSORS_CONF).
patch_file(
    'bsd_sysctl.cpp',
    ('#include "commpage.h"', '#include "commpage.h"'),
    (
        'int ncpu() { return static_cast<int>(sysconf(_SC_NPROCESSORS_CONF)); }',
        'int ncpu() { return commpage::ncpu(); }',
    ),
)

# 3. mig.cpp: use cached commpage::ncpu(), and replace fopen() with raw open/read/close.
patch_file(
    'mig.cpp',
    (
        '#include <sys/sysinfo.h>',
        '#include <fcntl.h>\n#include <sys/sysinfo.h>\n#include "commpage.h"',
    ),
    (
        'int ncpu() { return static_cast<int>(sysconf(_SC_NPROCESSORS_CONF)); }',
        'int ncpu() { return commpage::ncpu(); }\n\n'
        'ssize_t read_file_buf(const char* path, char* buf, size_t cap) {\n'
        '  if (cap < 2) return -1;\n'
        '  int fd = open(path, O_RDONLY | O_CLOEXEC);\n'
        '  if (fd < 0) return -1;\n'
        '  size_t got = 0;\n'
        '  while (got + 1 < cap) {\n'
        '    ssize_t n = read(fd, buf + got, cap - 1 - got);\n'
        '    if (n > 0) { got += static_cast<size_t>(n); continue; }\n'
        '    if (n < 0 && errno == EINTR) continue;\n'
        '    break;\n'
        '  }\n'
        '  close(fd);\n'
        '  buf[got] = 0;\n'
        '  return static_cast<ssize_t>(got);\n'
        '}',
    ),
    (
        '''void processor_load(uint32_t* ticks, int count) {
  if (FILE* stat = fopen("/proc/stat", "re")) {
    char line[512];
    while (fgets(line, sizeof line, stat)) {
      int cpu;
      unsigned long long user, nice, system, idle, wait, irq, soft;
      if (sscanf(line, "cpu%d %llu %llu %llu %llu %llu %llu %llu", &cpu, &user, &nice,
                 &system, &idle, &wait, &irq, &soft) != 8 || cpu < 0 || cpu >= count) continue;
      auto* row = ticks + cpu * 4;
      row[0] = user;
      row[1] = system + irq + soft;
      row[2] = idle + wait;
      row[3] = nice;
    }
    fclose(stat);
    return;
  }
  // Android apps often cannot read /proc/stat. cpuidle exposes aggregate
  // idle residency in microseconds, but cannot split busy time by privilege.
  timespec ts{};
  clock_gettime(CLOCK_MONOTONIC, &ts);
  uint64_t elapsed = ts.tv_sec * 1000000ull + ts.tv_nsec / 1000;
  for (int cpu = 0; cpu < count; ++cpu) {
    uint64_t idle = 0;
    int state = 0;
    for (;; ++state) {
      char path[128];
      snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpuidle/state%d/time", cpu, state);
      FILE* f = fopen(path, "re");
      if (!f) break;
      unsigned long long us;
      int got = fscanf(f, "%llu", &us);
      fclose(f);
      if (got != 1) break;
      idle += us;
    }
    if (state && idle <= elapsed) {
      ticks[cpu * 4] = (elapsed - idle) / 10000;
      ticks[cpu * 4 + 2] = idle / 10000;
    }
  }
}''',
        '''void processor_load(uint32_t* ticks, int count) {
  char buf[16384];
  if (read_file_buf("/proc/stat", buf, sizeof buf) > 0) {
    for (char* p = buf; *p;) {
      char* nl = strchr(p, '\\n');
      if (nl) *nl = 0;
      int cpu;
      unsigned long long user, nice, system, idle, wait, irq, soft;
      if (sscanf(p, "cpu%d %llu %llu %llu %llu %llu %llu %llu", &cpu, &user, &nice,
                 &system, &idle, &wait, &irq, &soft) == 8 && cpu >= 0 && cpu < count) {
        auto* row = ticks + cpu * 4;
        row[0] = user;
        row[1] = system + irq + soft;
        row[2] = idle + wait;
        row[3] = nice;
      }
      if (!nl) break;
      p = nl + 1;
    }
    return;
  }
  timespec ts{};
  clock_gettime(CLOCK_MONOTONIC, &ts);
  uint64_t elapsed = ts.tv_sec * 1000000ull + ts.tv_nsec / 1000;
  for (int cpu = 0; cpu < count; ++cpu) {
    uint64_t idle = 0;
    int state = 0;
    for (;; ++state) {
      char path[128], val[64];
      snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpuidle/state%d/time", cpu, state);
      if (read_file_buf(path, val, sizeof val) <= 0) break;
      unsigned long long us;
      if (sscanf(val, "%llu", &us) != 1) break;
      idle += us;
    }
    if (state && idle <= elapsed) {
      ticks[cpu * 4] = (elapsed - idle) / 10000;
      ticks[cpu * 4 + 2] = idle / 10000;
    }
  }
}''',
    ),
    (
        '''uint32_t vm_stats(int32_t* out, uint32_t cap) {
  uint32_t v[40] = {};
  FILE* f = fopen("/proc/meminfo", "re");
  if (f) {
    char line[128], key[32];
    unsigned long long kb = 0;
    while (fgets(line, sizeof line, f)) {
      if (sscanf(line, "%31s %llu", key, &kb) != 2) continue;
      uint32_t pages = static_cast<uint32_t>(kb / 16);
      if (!strcmp(key, "MemFree:")) v[0] = pages;
      else if (!strcmp(key, "Active:")) v[1] = pages;
      else if (!strcmp(key, "Inactive:")) v[2] = pages;
      else if (!strcmp(key, "Unevictable:") || !strcmp(key, "SUnreclaim:") ||
               !strcmp(key, "KernelStack:") || !strcmp(key, "PageTables:")) v[3] += pages;
      else if (!strcmp(key, "Active(file):") || !strcmp(key, "Inactive(file):")) v[34] += pages;
      else if (!strcmp(key, "Active(anon):") || !strcmp(key, "Inactive(anon):")) v[35] += pages;
    }
    fclose(f);
  }
  uint32_t n = cap < 40 ? cap : 40;
  memcpy(out, v, n * 4);
  return n;
}''',
        '''uint32_t vm_stats(int32_t* out, uint32_t cap) {
  uint32_t v[40] = {};
  char buf[8192];
  if (read_file_buf("/proc/meminfo", buf, sizeof buf) > 0) {
    char key[32];
    unsigned long long kb = 0;
    for (char* p = buf; *p;) {
      char* nl = strchr(p, '\\n');
      if (nl) *nl = 0;
      if (sscanf(p, "%31s %llu", key, &kb) == 2) {
        uint32_t pages = static_cast<uint32_t>(kb / 16);
        if (!strcmp(key, "MemFree:")) v[0] = pages;
        else if (!strcmp(key, "Active:")) v[1] = pages;
        else if (!strcmp(key, "Inactive:")) v[2] = pages;
        else if (!strcmp(key, "Unevictable:") || !strcmp(key, "SUnreclaim:") ||
                 !strcmp(key, "KernelStack:") || !strcmp(key, "PageTables:")) v[3] += pages;
        else if (!strcmp(key, "Active(file):") || !strcmp(key, "Inactive(file):")) v[34] += pages;
        else if (!strcmp(key, "Active(anon):") || !strcmp(key, "Inactive(anon):")) v[35] += pages;
      }
      if (!nl) break;
      p = nl + 1;
    }
  }
  uint32_t n = cap < 40 ? cap : 40;
  memcpy(out, v, n * 4);
  return n;
}''',
    ),
)

# 4. proc.cpp: replace fopen("/proc/meminfo") in shed_under_pressure() with raw open/read/close,
#    and protect codesign g_sig_mu across fork_guest().
patch_file(
    'proc.cpp',
    (
        '''  trap::necp_before_fork();
  pid_t child = ::fork();''',
        '''  trap::necp_before_fork();
  trap::codesign_before_fork();
  pid_t child = ::fork();''',
    ),
    (
        '''  trap::necp_after_fork();''',
        '''  trap::codesign_after_fork();
  trap::necp_after_fork();''',
    ),
    (
        '''  long total_kb = 0, avail_kb = 0;
  if (FILE* f = fopen("/proc/meminfo", "r")) {
    char line[128];
    while (fgets(line, sizeof line, f)) {
      if (sscanf(line, "MemTotal: %ld", &total_kb) == 1) continue;
      if (sscanf(line, "MemAvailable: %ld", &avail_kb) == 1) break;
    }
    fclose(f);
  }''',
        '''  long total_kb = 0, avail_kb = 0;
  {
    int fd = open("/proc/meminfo", O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
      char buf[4096];
      size_t got = 0;
      while (got + 1 < sizeof buf) {
        ssize_t r = read(fd, buf + got, sizeof buf - 1 - got);
        if (r > 0) { got += static_cast<size_t>(r); continue; }
        if (r < 0 && errno == EINTR) continue;
        break;
      }
      close(fd);
      buf[got] = 0;
      for (char* p = buf; *p;) {
        char* nl = strchr(p, '\\n');
        if (nl) *nl = 0;
        if (sscanf(p, "MemTotal: %ld", &total_kb) == 1) {
          if (!nl) break;
          p = nl + 1;
          continue;
        }
        if (sscanf(p, "MemAvailable: %ld", &avail_kb) == 1) break;
        if (!nl) break;
        p = nl + 1;
      }
    }
  }''',
    ),
)

# 5. trap.h & codesign.cpp: lock/unlock g_sig_mu across fork_guest().
patch_file(
    'trap.h',
    (
        'bool entitlement(const char* guest_path, const char* key, char* out, size_t cap);',
        'void codesign_before_fork();\nvoid codesign_after_fork();\n'
        'bool entitlement(const char* guest_path, const char* key, char* out, size_t cap);',
    ),
)

patch_file(
    'codesign.cpp',
    (
        'bool entitlement(const char* guest_path, const char* key, char* out, size_t cap) {',
        'void codesign_before_fork() { g_sig_mu.lock(); }\n'
        'void codesign_after_fork() { g_sig_mu.unlock(); }\n\n'
        'bool entitlement(const char* guest_path, const char* key, char* out, size_t cap) {',
    ),
)

# 6. bsd_proc.cpp: replace fopen() with raw open/read/close.
patch_file(
    'bsd_proc.cpp',
    (
        '#include <unistd.h>',
        '#include <cerrno>\n#include <fcntl.h>\n#include <unistd.h>',
    ),
    (
        '''  FILE* file = fopen(path, "re");
  if (!file) return;
  const char* end = fgets(line, sizeof line, file) ? strrchr(line, ')') : nullptr;
  fclose(file);''',
        '''  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return;
  ssize_t nr;
  do { nr = read(fd, line, sizeof line - 1); } while (nr < 0 && errno == EINTR);
  close(fd);
  if (nr <= 0) return;
  line[nr] = 0;
  const char* end = strrchr(line, ')');''',
    ),
)

# 7. bsd_if.cpp: replace fopen() with raw open/read/close.
patch_file(
    'bsd_if.cpp',
    (
        '#include <unistd.h>',
        '#include <cerrno>\n#include <fcntl.h>\n#include <unistd.h>',
    ),
    (
        '''  if (FILE* f = fopen(file, "rb")) {
    uint32_t entry[4];  // address, mask, gateway and default route presence in network order
    while (fread(entry, sizeof entry, 1, f) == 1) {
      if (entry[0] != info.addr) continue;
      info.mask = entry[1];
      info.gateway = entry[2];
      info.has_default = entry[3] != 0;
      fclose(f);
      return info;
    }
    fclose(f);
  }''',
        '''  {
    int fd = open(file, O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
      uint32_t entry[4];
      while (true) {
        size_t got = 0;
        while (got < sizeof entry) {
          ssize_t r = read(fd, reinterpret_cast<uint8_t*>(entry) + got, sizeof entry - got);
          if (r > 0) { got += static_cast<size_t>(r); continue; }
          if (r < 0 && errno == EINTR) continue;
          break;
        }
        if (got != sizeof entry) break;
        if (entry[0] != info.addr) continue;
        info.mask = entry[1];
        info.gateway = entry[2];
        info.has_default = entry[3] != 0;
        close(fd);
        return info;
      }
      close(fd);
    }
  }''',
    ),
)

# 8. bsd_net.cpp: replace fopen() calls in resolve4_linux_dns() with raw open/read/close.
patch_file(
    'bsd_net.cpp',
    (
        '''  {
    char pathbuf[path::kMax + 32];
    snprintf(pathbuf, sizeof pathbuf, "%s/../network-dns", path::root());
    if (FILE* f = fopen(pathbuf, "r")) {
      char line[128];
      while (nservers < 4 && fgets(line, sizeof line, f)) {
        char ip[96];
        if (sscanf(line, " %95s", ip) == 1) add_server(ip);
      }
      fclose(f);
    }
  }
  if (FILE* f = fopen("/etc/resolv.conf", "r")) {
    char line[256];
    while (nservers < 4 && fgets(line, sizeof line, f)) {
      char ip[96];
      if (sscanf(line, " nameserver %95s", ip) != 1) continue;
      add_server(ip);
    }
    fclose(f);
  }''',
        '''  auto scan_dns_file = [&](const char* fpath, const char* fmt) {
    int fd = open(fpath, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return;
    char buf[4096];
    size_t got = 0;
    while (got + 1 < sizeof buf) {
      ssize_t r = read(fd, buf + got, sizeof buf - 1 - got);
      if (r > 0) { got += static_cast<size_t>(r); continue; }
      if (r < 0 && errno == EINTR) continue;
      break;
    }
    close(fd);
    buf[got] = 0;
    for (char* p = buf; nservers < 4 && *p;) {
      char* nl = strchr(p, '\\n');
      if (nl) *nl = 0;
      char ip[96];
      if (sscanf(p, fmt, ip) == 1) add_server(ip);
      if (!nl) break;
      p = nl + 1;
    }
  };
  {
    char pathbuf[path::kMax + 32];
    snprintf(pathbuf, sizeof pathbuf, "%s/../network-dns", path::root());
    scan_dns_file(pathbuf, " %95s");
  }
  scan_dns_file("/etc/resolv.conf", " nameserver %95s");''',
    ),
)

# 9. bsd_misc.cpp: replace fopen() for reboot marker with raw open/write/close.
patch_file(
    'bsd_misc.cpp',
    (
        '''      FILE* f = fopen(marker, "w");
      bool written = f && fputs(word, f) >= 0;
      if (f && fclose(f) != 0) written = false;''',
        '''      int mfd = open(marker, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
      size_t wlen = strlen(word);
      bool written = mfd >= 0 && write(mfd, word, wlen) == static_cast<ssize_t>(wlen);
      if (mfd >= 0 && close(mfd) != 0) written = false;''',
    ),
)

# 10. Reset remaining process-local mutexes after fork in iokit.cpp, vm.cpp, and gpu.cpp.
patch_file(
    'iokit.cpp',
    (
        '''void reset_after_fork() {
  // Held, perhaps, by a thread that is not here; the swaps in it are the parent's to show.
  new (&g_swaps_lock) std::mutex();
  new (&g_swaps_changed) std::condition_variable();
  g_swaps.clear();
  g_swaps_pid = 0;
  new (&g_acm_lock) std::mutex();
  g_acm_contexts.clear();
}''',
        '''namespace { void reset_hid_after_fork(); }

void reset_after_fork() {
  // Held, perhaps, by a thread that is not here; the swaps in it are the parent's to show.
  new (&g_swaps_lock) std::mutex();
  new (&g_swaps_changed) std::condition_variable();
  g_swaps.clear();
  g_swaps_pid = 0;
  new (&g_acm_lock) std::mutex();
  g_acm_contexts.clear();
  reset_hid_after_fork();
}''',
    ),
    (
        '''std::mutex g_hid_lock;
std::vector<HidService> g_hid;   // the services with a client''',
        '''std::mutex g_hid_lock;
std::vector<HidService> g_hid;   // the services with a client
void reset_hid_after_fork() {
  new (&g_hid_lock) std::mutex();
  g_hid.clear();
}''',
    ),
)

patch_file(
    'vm.cpp',
    (
        'void reset() {',
        'namespace { void reset_share_after_fork(); }\n\nvoid reset() {',
    ),
    (
        '  g_lock.clear();\n}',
        '  g_lock.clear();\n  reset_share_after_fork();\n}',
    ),
    (
        '  g_lock.clear();\n  set_range((kNestingStart - kGuestLo) / kPage',
        '  g_lock.clear();\n  reset_share_after_fork();\n  set_range((kNestingStart - kGuestLo) / kPage',
    ),
    (
        'std::atomic<int64_t> g_released_ns{0};',
        'std::atomic<int64_t> g_released_ns{0};\n\n'
        'void reset_share_after_fork() {\n'
        '  new (&g_share_lock) std::mutex();\n'
        '  g_holding.store(0, std::memory_order_relaxed);\n'
        '}',
    ),
)

patch_file(
    'gpu.cpp',
    (
        'std::mutex g_ram_lock;',
        'std::mutex g_ram_lock;\nstd::mutex g_note_lock;',
    ),
    (
        '  new (&g_ram_lock) std::mutex();',
        '  new (&g_ram_lock) std::mutex();\n  new (&g_note_lock) std::mutex();',
    ),
    (
        '    static std::mutex note_lock;\n    static uint64_t since_us = 0, calls = 0, calls_us = 0, submits = 0, submits_us = 0, longest_us = 0;\n    std::lock_guard<std::mutex> hold(note_lock);',
        '    static uint64_t since_us = 0, calls = 0, calls_us = 0, submits = 0, submits_us = 0, longest_us = 0;\n    std::lock_guard<std::mutex> hold(g_note_lock);',
    ),
)
