from pathlib import Path
src=Path('Vetro/crates')
base=Path('active/base')
s=(base/'board.rs').read_text()
a=s.index('pub struct Ram {')
a=s.rindex('\n\n',0,a)
s=s[:a]+'''

/// Each JIT checks its own inbox at every dispatch. Usually there are no
/// writes to executable pages. Publish / clear the hint under the same lock
/// as the set so that a racing insertion cannot lose its notification.
#[derive(Default)]
struct DirtyCode {
    pending: AtomicBool,
    pages: Mutex<std::collections::BTreeSet<u64>>,
}

impl DirtyCode {
    fn insert(&self, page: u64) {
        let mut pages = lock(&self.pages);
        pages.insert(page);
        self.pending.store(true, Ordering::SeqCst);
    }

    fn take(&self, out: &mut Vec<u64>) {
        if self.pending.load(Ordering::SeqCst) {
            let mut pages = lock(&self.pages);
            out.extend(core::mem::take(&mut *pages));
            self.pending.store(false, Ordering::SeqCst);
        }
    }

    fn clear(&self) {
        let mut pages = lock(&self.pages);
        pages.clear();
        self.pending.store(false, Ordering::SeqCst);
    }
}'''+s[a:]
s=s.replace('dirty: Vec<Mutex<std::collections::BTreeSet<u64>>>','dirty: Vec<DirtyCode>').replace('map(|_| Mutex::new(std::collections::BTreeSet::new()))','map(|_| DirtyCode::default())').replace('lock(d).clear();','d.clear();').replace('lock(d).insert(page);','d.insert(page);')
a=s.index('        let mut d = lock(&self.dirty[i]);')
b=s.index('\n    }',a)
s=s[:a]+'''        self.dirty[i].take(out);'''+s[b:]
a=s.index('    /// The RAM in pieces (hash')
s=s[:a]+'''    #[test]
    fn dirty_notifications_survive_concurrent_drains_and_consumer_changes() {
        let queue = DirtyCode::default();
        let mut out = vec![0];
        std::thread::scope(|scope| {
            let producer = scope.spawn(|| {
                for page in 1..=8192 {
                    queue.insert(page);
                }
            });
            while !producer.is_finished() {
                queue.take(&mut out);
                std::thread::yield_now();
            }
        });
        queue.take(&mut out);
        assert!(out.iter().copied().eq(0..=8192));
        queue.insert(8193);
        queue.clear();
        queue.take(&mut out);
        assert_eq!(out.len(),8193);
        queue.insert(8194);
        queue.take(&mut out);
        assert_eq!(out.last(),Some(&8194));
    }

'''+s[a:]
(src/'vetro-machine/src/board.rs').write_text(s)
s=(base/'step.rs').read_text()
s=s.replace('static WORDS:Box<[Cell<Option<(u32,Insn)>>]>=vec![Cell::new(None);8192].into_boxed_slice();','''// Constant TLS allows inlining the lookup, including on the
            // worker cores. No per-step lazy initialization or drop glue.
            static WORDS: [Cell<Option<(u32, Insn)>>; 8192] =
                const { [const { Cell::new(None) }; 8192] };''')
(src/'vetro-cpu/src/sys/step.rs').write_text(s)
s=(base/'sys.rs').read_text()
a=s.index('    /// Looks up the block of `pc`')
s=s[:a]+'''    /// A key in the front has neither a compiled variant nor a jump
    /// target. Only count entries strictly below promotion. On a miss
    /// leave everything untouched for the full lookup, which also handles
    /// pending translations and collisions.
    #[inline]
    fn still_cold(&mut self, key: Key) -> bool {
        if self.hot_threshold <= 1 || key.0 & 3 != 0 {
            return false;
        }
        let f = &mut self.front[front_index(key)];
        if f.key() != key || f.seen + 1 >= self.hot_threshold {
            return false;
        }
        f.seen += 1;
        self.stats.lookups += 1;
        self.stats.look_cold += 1;
        self.stats.front_hits += 1;
        true
    }

'''+s[a:]
a=s.index('        self.cache.stats.calls += 1;\n        self.drain(phys);')
b=s.index('        let at = self.cache.at;',a)
s=s[:a]+'''        self.cache.stats.calls += 1;
        self.drain(phys);
        let sys = target(cpu, self.yields, self.parallel);
        let (el, fl) = (sys.el, flags(sys));
        let time = self.time.take();
        self.cache.missed = None;
        // The cold path cannot execute cached code or touch the JIT TLB.
        // Leave the regime and RAM refresh until a lookup may use them.
        // The interpreter fetches through the live MMU on every cold run.
        if budget != 0
            && !self.abort.as_ref().is_some_and(|a| a.load(std::sync::atomic::Ordering::Relaxed))
            && self.cache.still_cold((cpu.pc, fl))
        {
            self.cache.stats.run_cold += 1;
            return SysRun { steps: 0, next: Next::Cold, flushed: core::mem::take(&mut self.flushed) };
        }
        self.sync_regime(cpu, mmu);
        self.sync_ram(phys);
        let mut regs = translation_regs(cpu);
'''+s[b:]
s=s.replace('        let mut pc = cpu.pc;\n        let time = self.time.take();\n        self.cache.missed = None;', '        let mut pc = cpu.pc;')
a=s.index('    #[test]\n    fn the_cold_front_counts_like_the_map')
s=s[:a]+'''    #[test]
    fn early_cold_counts_stop_at_promotion_and_respect_flags() {
        let mut c: Cache<()> = Cache::new(4,16);
        let key = (0x4000_0000,1);
        assert!(!c.still_cold(key));
        c.put_front(key,1);
        assert!(!c.still_cold((key.0,0)));
        assert!(c.still_cold(key));
        assert!(c.still_cold(key));
        assert!(!c.still_cold(key));
        assert_eq!(c.stats.lookups,2);
        let mut cpu=Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut mmu=Mmu::new(Mmu::PA_BITS_CORTEX_A53);
        assert_eq!(c.lookup(key.0,key.1,129,&translation_regs(&cpu),1,&mut mmu,&mut NoRam),Look::Translate(key.0));
        c.record(key, key.0, None);
        assert!(!c.still_cold(key));
        let other=(key.0+4,1);
        c.put_front(other,1);
        c.seed(&[other]);
        assert!(!c.still_cold(other));
    }

'''+s[a:]
(src/'vetro-jit/src/sys.rs').write_text(s)
