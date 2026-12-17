from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'sys.rs';s=p.read_text()
a=s.index('    #[test]\n    fn fetch_context_tracks_only')
s=s[:a]+'''    #[test]
    fn interpreter_cache_respects_remaps_and_replacements() {
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let regs = translation_regs(&cpu);
        let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
        let mut cache: Cache<()> = Cache::new(1,16);
        let pc = 0x2000;
        let key = (pc,1);
        let ctx = cache.ctx(1,pc);
        let slot = front_index(key) & (ONE_SLOTS-1);
        cache.record(key,pc,None);
        assert_eq!(cache.lookup(pc,1,ctx,&regs,1,&mut mmu,&mut NoRam),Look::One);
        assert_eq!(cache.one[slot],(pc,ctx,0));
        cache.blocks.clear();
        // A new mapping at the same virtual address cannot reuse the hint.
        cache.lo = 0x4000;
        let next = cache.ctx(1,pc);
        assert_ne!(ctx,next);
        assert_eq!(cache.lookup(pc,1,next,&regs,1,&mut mmu,&mut NoRam),Look::Translate(pc));
        cache.inval_gen+=1;
        assert_eq!(cache.lookup(pc,1,ctx,&regs,1,&mut mmu,&mut NoRam),Look::Translate(pc));
        cache.record(key,pc,None);
        assert_eq!(cache.one[slot],(0,0,0));
    }

'''+s[a:]
p.write_text(s)
