
/// S/D/Q literals read current data through the ordinary memory path.
/// Include negative displacements, an unaligned Q straddling a page and
/// a failed upper half. Leave unrelated lanes nonzero to catch partial writes.
#[test]
fn vector_literal_loads_use_live_memory() {
    for (opc, delta, mapped) in [(0u32, -132i64, true), (1, 120, true), (2, -16, true), (2, 4088, true), (2, 4088, false)] {
        let start = CODE+4096;
        let literal = start.wrapping_add(delta as u64);
        let mut mem=UserMemory::new();
        let mut code=vec![0u8;if mapped {12288}else{8192}];
        let ldr=with_field(0x1c00001f | (opc<<30),5,19,delta/4);
        code[4096..4100].copy_from_slice(&ldr.to_le_bytes());
        code[4100..4104].copy_from_slice(&0x17ffffffu32.to_le_bytes());
        mem.map(CODE,code,Perm::RX).unwrap();
        let mut cpu=Cpu::new();
        cpu.pc=start;
        cpu.v.fill(u128::MAX);
        let mut jit=JitCpu::new(NativeEngine::new(),JitConfig{hot_threshold:0,..JitConfig::default()});
        for value in [0x1234_5678_89ab_cdef_7654_3210_0abc_def0u128, 0xaaaabbbbccccdddd_1122334455667788] {
            mem.poke(literal,&value.to_le_bytes()[..if mapped {16} else {8}]).unwrap();
            let mut reference=cpu.clone();
            let mut expected=Ok(());
            for _ in 0..8 {
                expected=reference.step(&mut mem);
                if expected.is_err(){break;}
            }
            let before=jit.stats;
            let (_, actual)=jit.run(&mut cpu,&mut mem,8);
            assert_eq!(actual,expected);
            assert_eq!((cpu.pc,cpu.v),(reference.pc,reference.v));
            if mapped {
                assert!(actual.is_ok());
                // The Q runtime sends page crossings to the interpreter so
                // the entire transfer has one precise exception boundary.
                let split=if delta==4088 {4}else{0};
                assert_eq!(jit.stats.jit_steps-before.jit_steps,8-split);
                assert_eq!(jit.stats.faults-before.faults,split);
                assert_eq!(jit.stats.interp_steps-before.interp_steps,split);
            } else {
                assert!(actual.is_err());
                assert_eq!(cpu.v[31],u128::MAX);
                break;
            }
        }
    }
}
