    #[test]
    fn half_division_matches_arm_at_rounding_boundaries() {
        use vetro_cpu::simd::fp;
        let mut st = [0; off::SIZE];
        let op = FpInsn::Dp2 { ty: 3, opcode: 1, rn: 0, rm: 1, rd: 0 };
        let v = off::V as usize;
        let f = off::FPSR as usize;
        for m in [0x0001u16, 0x03ff, 0x0400, 0x3800, 0x3c01, 0x4200, 0x6400, 0xfbff] {
            st[v+16..v+18].copy_from_slice(&m.to_le_bytes());
            for n in 0u16..0x7c00 {
                st[v..v+2].copy_from_slice(&n.to_le_bytes());
                st[f..f+4].fill(0);
                assert_eq!(half_scalar(&mut st, op, 0), Some(0));
                let mut ctx=fp::Ctx::new(0);
                let want=fp::div(fp::H,n.into(),m.into(),&mut ctx);
                let got=u16::from_le_bytes(st[v..v+2].try_into().unwrap());
                let flags=u32::from_le_bytes(st[f..f+4].try_into().unwrap());
                assert_eq!((got, flags), (want as u16,ctx.flags), "{n:x}/{m:x}");
            }
        }
        // Zero denominators and special operands must fall back intact.
        for (n,m) in [(0x3c00u16,0u16),(0,0x8000),(0,0x7c00),(0x7e01,0x3c00)] {
            st[v..v+2].copy_from_slice(&n.to_le_bytes());
            st[v+16..v+18].copy_from_slice(&m.to_le_bytes());
            let before=st;
            assert_eq!(half_scalar(&mut st,op,0), None);
            assert_eq!(st,before);
        }
    }

