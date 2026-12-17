from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/helper.rs')
s=Path('stretch/before-fp.rs').read_text()
a=s.index('/// `env.simd(state')
s=s[:a]+Path('stretch/fastfp.rs').read_text()+s[a:]
s=s.replace('rd32(st, off::FPCR) == 0 && half_vector(st, op)','rd32(st, off::FPCR) == 0 && (half_vector(st, op) || refinement(st, op))')
s=s.replace('        copy_v_in(&mut cpu.v, &st[v..v + 512]);','''        let partial = match i {
            SimdInsn::Fp(op) if !profiling => Some(fp_inputs(cpu,st,op)),
            _ => { copy_v_in(&mut cpu.v, &st[v..v + 512]); None }
        };''')
s=s.replace('        copy_v_out(&mut st[v..v + 512], &cpu.v);','''        match partial {
            Some(Some(rd)) => {
                let o=v+16*rd as usize;
                st[o..o+16].copy_from_slice(&cpu.v[rd as usize].to_le_bytes());
            }
            Some(None) => {}
            None => copy_v_out(&mut st[v..v + 512], &cpu.v),
        }''')
s=s.replace('''        if x & 0x7c00 == 0x7c00 || y & 0x7c00 == 0x7c00 {
            return false;
        }''','''        if x & 0x7c00 == 0x7c00 || y & 0x7c00 == 0x7c00 {
            use vetro_cpu::simd::fp;
            let mut ctx = fp::Ctx::new(0);
            let bits = match op {
                Op::Multiply => fp::mul(fp::H, x as u64, y as u64, &mut ctx),
                Op::Step(sqrt) => fp::step_fused(fp::H,x as u64,y as u64,sqrt,&mut ctx),
                _ => return false,
            };
            flags |= ctx.flags;
            result[2*j..2*j+2].copy_from_slice(&(bits as u16).to_le_bytes());
            continue;
        }''')
s=s.replace('0x0ea1d8f0, 0x7ea1d8e7,','''0x0ea1d8f0, 0x7ea1d8e7, 0x0eb3fed3,0x0e33fed3,0x5eb3fed3,0x5e33fed3,
                0x1fc30b18, 0x1f410800, 0x1ef07800, 0x1ee54ce0, 0x5e79dab5,''')
s=s.replace('for w in [word, if word & 0x10000000 == 0','for w in [word, if word & 0x10000000 == 0')
src.write_text(s)
