from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'sys.rs';s=p.read_text()
a=s.index('    #[test]\n    fn atomic_probe_fills')
b=s.index('        struct TestRam;',a)
c=s.index('        let mut cpu = Cpu::new();',b)
d=s.index('        let tag = |addr, write|',c)
test=s[c:d]
s=s[:a]+s[b:c]+'''    #[test]
    fn user_copy_rebinds_only_after_a_valid_access_and_drops_stale_entries() {
'''+test+'''        let at = 16;
        let old = at + area::tlb(0,false) as usize + area::tlb_slot(0x1000)*16;
        let new = at + area::tlb(0,false) as usize + area::tlb_slot(0x2000)*16;
        let load = translate::SIZE_UNPRIV | 8;
        assert!(host.ld(&mut mem,0x1fff,load).is_err());
        assert!(!host.cache.utlb_ok());
        assert_eq!(state::read_u32(&mem,at,off::UTLB),0);
        assert!(host.ld(&mut mem,0x1000,load).is_ok());
        assert!(host.cache.utlb_ok());
        assert_eq!(state::read_u32(&mem,at,off::UTLB),1);
        assert_eq!(state::read_u64(&mem,old,0),0x1000);

        host.cache.lo = 0x3000;
        host.regs.ttbr0 = 0x3000;
        state::write_u32(&mut mem,at,off::UTLB,0);
        host.regs.sctlr |= sctlr::E0E;
        assert!(host.ld(&mut mem,0x2000,load).is_ok());
        assert!(!host.cache.utlb_ok());
        assert_eq!(state::read_u32(&mem,at,off::UTLB),0);
        host.regs.sctlr &= !sctlr::E0E;
        assert!(host.ld(&mut mem,0x2000,load).is_ok());
        assert_eq!(state::read_u64(&mem,old,0),area::TLB_INVALID);
        assert_eq!(state::read_u64(&mem,new,0),0x2000);
        assert_eq!(state::read_u32(&mem,at,off::UTLB),1);
        assert!(!host.fill(&mut mem,0x2000,0x2000,true,true,0));
        assert!(!host.fill(&mut mem,0x3000,0x3000,true,true,0));
    }

    #[test]
    fn cross_half_resolve_returns_to_the_context_selector() {
'''+test+'''        state::write_u64(&mut mem,16,off::PC,0xffff_0000_0000_0000);
        assert!(!host.resolve(&mut mem));
        assert!(host.cache.missed.is_none());
        assert_eq!(host.cache.stats.lookups,0);
    }

'''+s[a:b]+s[c:]
p.write_text(s)
p=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=p.read_text()
a=s.index('    /// Interpreter steps reach the shared')
s=s[:a]+'''    #[test]
    fn cold_fetch_rereads_ram_and_returns_to_full_steps_for_system_instructions() {
        let cfg = crate::MachineConfig {ram_size: 1 << 20,cpus:2,..Default::default()};
        let mut m = Machine::with_devices(&cfg,&crate::Devices::none());
        let base = vetro_platform::map::RAM_BASE;
        let add = 0x91000421_u32; // add x1,x1,#1
        let nop = 0xd503201f_u32;
        let timer = 0xd53be040_u32; // mrs x0,cntvct_el0
        for (i,word) in [add,nop,timer,add].into_iter().enumerate() {
            assert!(m.board.ram().write(base + 4*i as u64,&word.to_le_bytes()));
        }
        m.cpu.pc=base;
        m.cpu.x[1]=0;
        let others=m.start_parallel().unwrap();
        let board=m.board.clone();
        let mut core=m.par.take().unwrap();
        let mut code=None;
        assert_eq!(core.cold_step(&board,&mut code),Some(SysEvent::Executed));
        assert!(code.is_some());
        assert!(board.ram().write(base+4,&add.to_le_bytes()));
        assert_eq!(core.cold_step(&board,&mut code),Some(SysEvent::Executed));
        assert_eq!(core.cpu.x[1],2);
        assert_eq!(core.cold_step(&board,&mut code),None);
        assert_eq!(core.cpu.pc,base+8);
        core.interp=Next::Cold;
        assert_eq!(core.stretch(&board,2).0,2);
        assert_eq!(core.cpu.x[1],3);
        assert_eq!(core.cpu.pc,base+16);
        m.par=Some(core);
        m.stop_parallel(others);
    }

'''+s[a:]
p.write_text(s)
