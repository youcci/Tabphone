from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('sprint/scalar.rs').read_text()
i=s.index('    /// Code of a base block.')
s=s[:i]+'''    // Two consecutive Newton refinements of a four-lane FP16 reciprocal
    // square root. They frequently start a new block after FRSQRTE, so
    // verify its actual result in the helper. Match all operands, including
    // the multiply order (NaNs), and never cross a basic block boundary.
    fn root_steps(&mut self, bb: &Bb, start: usize) -> bool {
        let w = &bb.words[start..];
        if w.len()<6 || w[0] & !0x1f03ff != 0x2e401c00 || self.rec.is_some() {
            return false;
        }
        let tmp=w[0]&31;
        let dst=(w[0]>>5)&31;
        let src=(w[1]>>5)&31;
        if tmp==dst || tmp==src || dst==src {return false;}
        let mul=|d,n,m| 0x2e401c00u32 | d | (n<<5) | (m<<16);
        let square=mul(tmp,dst,dst);
        let step=0x0ec03c00 | tmp | (src<<5) | (tmp<<16);
        if w[..6]!=[square,step,mul(dst,tmp,dst),square,step,mul(dst,dst,tmp)] {
            return false;
        }
        self.simd=true;
        self.f.local_get(L_STATE).i32_const(crate::helper::ROOT_STEPS as i32)
            .i64_const((src | dst<<5 | tmp<<10) as i64).i32_const(0);
        self.call_rt(F_SIMD);
        self.f.op(op::I64_EQZ).if_(BLOCK_EMPTY);
        for &word in &w[..6] {
            self.word=word;
            let Insn::Simd(insn)=vetro_cpu::decode(word) else { unreachable!() };
            self.simd_helper(&insn);
        }
        self.f.end();
        true
    }

'''+s[i:]
s=s.replace('            let n = self.memory_run(bb, i);','''            if self.root_steps(bb,i){
                covered=i+6;
                continue;
            }
            let n = self.memory_run(bb, i);''')
(src/'translate.rs').write_text(s)
s=Path('sprint/helper.rs').read_text()
a=s.index('/// `env.simd(state')
s=s[:a]+'''// Zero is never a SIMD instruction. This private request uses the
// existing helper ABI. Return 0 without side effects for ordinary
// execution of the six instructions, 1 after committing their result.
pub(crate) const ROOT_STEPS:u32=0;

#[derive(Clone,Copy)]
struct Root {
    estimate:u16,
    result:u16,
    correction:u16,
    flags:u32,
}

fn root_result(input:u16)->Root {
    use vetro_cpu::simd::fp::{self,H};
    let mut ctx=fp::Ctx::new(0);
    let x=u64::from(input);
    let estimate=fp::rsqrt_estimate(H,x,&mut ctx);
    // FRSQRTE preceded this sequence. Its flags do not belong to it.
    ctx.flags=0;
    let square=fp::mul(H,estimate,estimate,&mut ctx);
    let step=fp::step_fused(H,x,square,true,&mut ctx);
    let y=fp::mul(H,step,estimate,&mut ctx);
    let square=fp::mul(H,y,y,&mut ctx);
    let correction=fp::step_fused(H,x,square,true,&mut ctx);
    let result=fp::mul(H,y,correction,&mut ctx);
    Root {estimate:estimate as u16,result:result as u16,correction:correction as u16,flags:ctx.flags}
}

fn root_steps(st:&mut [u8], regs:u64)->bool {
    use std::cell::Cell;
    thread_local! {
        // Indexed by all 16 input bits. Each worker populates just
        // the values it encounters, once, with ARM reference arithmetic.
        static TABLE: Box<[Cell<Option<Root>>]> = (0..65536).map(|_| Cell::new(None)).collect();
    }
    let reg=|r:u64|off::V as usize+16*(r as usize&31);
    let (src,dst,tmp)=(reg(regs),reg(regs>>5),reg(regs>>10));
    let mode=off::FPCR as usize;
    if st[mode..mode+4]!=[0;4] || PROFILE.with_borrow(Option::is_some) {
        return false;
    }
    TABLE.with(|table|{
        let mut y=[0;16];
        let mut t=[0;16];
        let mut flags=0;
        for i in (0..8).step_by(2){
            let read=|r:usize| u16::from_le_bytes([st[r+i],st[r+i+1]]);
            let x=read(src);
            let slot=&table[x as usize];
            let entry=slot.get().unwrap_or_else(||{
                let v=root_result(x);
                slot.set(Some(v));
                v
            });
            if read(dst)!=entry.estimate {return false;}
            y[i..i+2].copy_from_slice(&entry.result.to_le_bytes());
            t[i..i+2].copy_from_slice(&entry.correction.to_le_bytes());
            flags|=entry.flags;
        }
        st[tmp..tmp+16].copy_from_slice(&t);
        commit_vector(st,dst,y,flags)
    })
}

'''+s[a:]
s=s.replace('    let (i, io) = decoded(word);','''    if word==ROOT_STEPS {
        let hit=root_steps(&mut mem[at..at+off::SIZE],x);
        if hit {CALLS.set(CALLS.get()+1);}
        return u64::from(hit);
    }
    let (i, io) = decoded(word);''')
a=s.index('    #[test]\n    fn direct_root_tables')
s=s[:a]+'''    #[test]
    fn root_steps_match_arm_for_all_half_inputs_and_reject_stale_estimates() {
        let mut cpu=Cpu::new();
        let regs=16 | 5<<5 | 7<<10;
        let steps=[0x2e451ca7,0x0ec73e07,0x2e451ce5,0x2e451ca7,0x0ec73e07,0x2e471ca5].map(|word|{
            let Insn::Simd(i)=vetro_cpu::decode(word) else {unreachable!()};
            i
        });
        let Insn::Simd(estimate)=vetro_cpu::decode(0x2ef9da05) else {unreachable!()};
        for base in (0..65536u32).step_by(4) {
            cpu.v[16]=(0..4).fold(0,|v,j|v | (u128::from(base+j)<<(j*16)));
            vetro_cpu::simd::exec_dp(&mut cpu,estimate);
            cpu.v[5]|=u128::MAX<<64;
            cpu.v[7]=u128::MAX;
            cpu.fpsr=1<<27;
            let (s,r)=run(&cpu,ROOT_STEPS,regs);
            assert_eq!(r,1);
            for i in steps {vetro_cpu::simd::exec_dp(&mut cpu,i);}
            for d in [5,7,16]{
                assert_eq!(s.v[d],[cpu.v[d] as u64,(cpu.v[d]>>64) as u64],"input {base}");
            }
            assert_eq!(s.fpsr,cpu.fpsr,"flags for {base}");
        }
        for mode in [0,1<<22]{
            vetro_cpu::simd::exec_dp(&mut cpu,estimate);
            cpu.fpcr=mode;
            if mode==0 {cpu.v[5]^=1<<48;}
            let (s,r)=run(&cpu,ROOT_STEPS,regs);
            assert_eq!(r,0);
            assert_eq!(s.fpsr,cpu.fpsr);
            for d in [5,7,16] {assert_eq!(s.v[d],[cpu.v[d] as u64,(cpu.v[d]>>64) as u64]);}
        }
    }

'''+s[a:]
(src/'helper.rs').write_text(s)
