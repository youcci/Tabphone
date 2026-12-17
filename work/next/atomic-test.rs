    #[test]
    fn atomic_probe_fills_only_ordinary_aligned_ram_without_writing() {
        struct TestRam;
        impl PhysMemory for TestRam {
            fn read(&mut self, _: u64, _: &mut [u8]) -> Result<(), BusError> {
                panic!("unexpected device read")
            }
            fn write(&mut self, _: u64, _: &[u8]) -> Result<(), BusError> {
                panic!("probe must not write memory")
            }
        }
        impl SysPhys for TestRam {
            fn ram_read(&mut self, pa: u64, buf: &mut [u8]) -> bool {
                buf.fill(0xa5);
                (0x1000..0x4000).contains(&pa)
            }
            fn ram_write(&mut self, _: u64, _: &[u8]) -> Option<bool> {
                panic!("probe must not write RAM")
            }
            fn watch_code(&mut self, _: u64) -> bool {
                false
            }
            fn is_watched(&self, page: u64) -> bool {
                page == 2
            }
            fn write_trapped(&self, page: u64) -> bool {
                page == 3
            }
            fn take_code_dirty(&mut self, _: &mut Vec<u64>) {}
        }
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut c: Cache<()> = Cache::new(1, 16);
        let mut mem = vec![0; 16 + area::SIZE as usize];
        let mut host = SysHost {
            cache: &mut c,
            mmu: &mut Mmu::new(Mmu::PA_BITS_CORTEX_A53),
            phys: &mut TestRam,
            v: &cpu.v,
            regs: translation_regs(&cpu),
            el: 1,
            fl: 1,
            ram: Some((0x1000, 0x8000, 0x5000)),
        };
        let tag = |addr, write| 16 + area::tlb(1, write) as usize + area::tlb_slot(addr) * 16;
        for addr in [0x1001, 0x1fff, 0x2000, 0x3000, 0x4000] {
            assert!(host.ld(&mut mem, addr, translate::SIZE_RMW | 8).is_err());
            assert_eq!(state::read_u64(&mem, tag(addr, true), 0), 0);
        }
        for n in [1, 2, 4, 8] {
            assert_eq!(host.ld(&mut mem, 0x1010, translate::SIZE_RMW | n), Ok(0));
            for write in [false, true] {
                assert_eq!(state::read_u64(&mem, tag(0x1010, write), 0), 0x1000);
                assert_eq!(state::read_u64(&mem, tag(0x1010, write), 8), 0x7000);
            }
        }
    }

