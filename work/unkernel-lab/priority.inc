// SPDX-License-Identifier: GPL-3.0-or-later
// Experimental eight-vCPU scheduling only. Limit migration of hot UI
// threads between independent kwemu code caches. General services remain
// eligible on every CPU. A child always resets its inherited affinity.
    const std::string_view program(base ? base + 1 : path_buf);
    const bool home = program == "SpringBoard";
    const bool compositor = program == "backboardd";
    const bool extension = strstr(path_buf, ".appex/");
    const bool app = !extension && strstr(path_buf, ".app/");
    const bool poster = program == "PosterBoard" || program == "CollectionsPoster";
    const bool urgent = program == "runningboardd" || program == "chronod" || poster;
    const bool support = program == "iconservicesagent" || program == "lsd" ||
                         program == "containermanagerd" || program == "cfprefsd" ||
                         program == "notifyd" || program == "logd" || program == "installd";
    const int priority = compositor ? -12 : home ? -10 : urgent ? -9 :
                         app ? -8 : support ? -5 : extension ? -3 : 0;
    if (setpriority(PRIO_PROCESS, 0, priority) != 0 && priority)
      ILOG(kLoad, "scheduling hint failed for %s", path_buf);
    if (sysconf(_SC_NPROCESSORS_ONLN) == 8) {
      const bool early = program == "MobileAssetEarlyBootTask" || program == "MSUEarlyBootTask" ||
                         program == "xpcroleaccountd" || program == "launchd_cache_loader";
      const unsigned long mask = early ? 0x02 : home ? 0x0e : compositor ? 0x30 :
                                 app ? 0xc8 : 0xff;
      if (syscall(SYS_sched_setaffinity, 0, sizeof(mask), &mask) != 0)
        ILOG(kLoad, "affinity hint failed for %s", path_buf);
    }
