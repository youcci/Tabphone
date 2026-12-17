
    #[test]
    fn half_results_and_cumulative_flags_match_arm() {
        use vetro_cpu::simd::fp::{Ctx,H,mul,step_fused};
        for x in 0..=u16::MAX {
            if x&0x7c00==0x7c00 {continue;}
            let mut flags=0;
            assert_eq!(narrow16(expand16(x),&mut flags),x);
            assert_eq!(flags,0);
            let mixed=(x.wrapping_mul(24593)^0x749d).rotate_right(5);
            for y in [mixed,0x8000,0x3800,0x0001,0x7bff,0xbc00] {
                if y&0x7c00==0x7c00 {continue;}
                let p=expand16(x)*expand16(y);
                for (idx,v) in [p,2.0-p,(3.0-p)*0.5].into_iter().enumerate(){
                    let mut reference=Ctx::new(0);
                    let want=if idx==0 {mul(H,x as u64,y as u64,&mut reference)}
                        else {step_fused(H,x as u64,y as u64,idx==2,&mut reference)};
                    let mut flags=0;
                    let got=narrow16(v,&mut flags);
                    assert_eq!((got,flags),(want as u16,reference.flags),"{x:#x} {y:#x} {idx}");
                }
            }
        }
    }

    #[test]
    fn half_vectors_cover_aliases_and_fallback(){
        let mut cpu=Cpu::new();
        let mut seed=0x32353277cdef3729u64;
        for n in 0..64 {
            for v in &mut cpu.v {
                let mut next=||{seed=seed.wrapping_mul(6364136223846793005).wrapping_add(1);seed};
                *v=(next() as u128)<<64|next() as u128;
            }
            cpu.fpcr=if n%4==0 {1<<22}else{0};
            cpu.fpsr=0x0800_0001;
            for word in [0x2e451ca7,0x0ec73e07,0x0e473e07,0x2e451ce5,0x0f0590c5,0x0e4d0400,0x0ecf0400]{
                for w in [word,word|(1<<30)]{
                    let Insn::Simd(i)=vetro_cpu::decode(w) else{panic!("{w:x}")};
                    let mut expected=cpu.clone();
                    vetro_cpu::simd::exec_dp(&mut expected,i);
                    let (s,_)=run(&cpu,w,0);
                    assert_eq!(s.fpsr,expected.fpsr,"{w:x}");
                    for (s,&v) in s.v.iter().zip(&expected.v){
                        assert_eq!(s[0] as u128|(s[1]as u128)<<64,v,"{w:x}");
                    }
                }
            }
        }
    }
