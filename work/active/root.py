from pathlib import Path
src=Path('Vetro/crates')
s=Path('active/base/fp.rs').read_text()
a=s.index('/// FRSQRTE: reciprocal square root estimate.')
s=s[:a]+'''// FRSQRTE and URSQRTE reduce the significand to one of 384 integers.
// Evaluate the architecture's integer search at compile time. Results
// include the implicit leading bit, also needed by the unsigned form.
const RSQRT: [u16; 384] = {
    let mut table = [0; 384];
    let mut i = 0;
    while i < table.len() {
        let v = (128 + i) as u64;
        let a = if v < 256 { 2*v+1 } else { ((v & !1)+1)*2 };
        let mut b = 512u64;
        while a * (b + 1) * (b + 1) < (1 << 28) {
            b += 1;
        }
        table[i] = b.div_ceil(2) as u16;
        i += 1;
    }
    table
};

#[test]
fn reciprocal_root_estimates_match_all_integer_boundaries() {
    for scaled in 128..512 {
        let a = if scaled < 256 { 2*scaled+1 } else { ((scaled >> 1)*2+1)*2 };
        let b = (((1u64<<28)-1)/a).isqrt();
        assert_eq!(RSQRT[(scaled-128) as usize] as u64, b.div_ceil(2));
        for fraction in [0, (1<<23)-1] {
            assert_eq!(unsigned_rsqrt_estimate(((scaled as u32)<<23)|fraction),(b.div_ceil(2) as u32)<<23);
        }
    }
}

'''+s[a:]
a=s.index('    let est = {',s.index('pub fn rsqrt_estimate'))
b=s.index('    ((result_exp',a)
s=s[:a]+'''    let est = RSQRT[scaled as usize - 128] as u64;
'''+s[b:]
a=s.index('    let mut a =',s.index('pub fn unsigned_rsqrt_estimate'))
b=s.index('\n}',a)
s=s[:a]+'''    (RSQRT[(x >> 23) as usize - 128] as u32) << 23'''+s[b:]
(src/'vetro-cpu/src/simd/fp.rs').write_text(s)
s=Path('active/base/helper.rs').read_text().replace('commit_half(', 'commit_vector(')
a=s.index('/// `env.simd(state')
s=s[:a]+'''// The QuartzCore mask path uses FRSQRTE on short vectors. Read the
// source before writing any lane (Rd can be Rn). The ordinary FP routines
// handle all modes and exceptions without staging all 32 vector registers.
fn estimate(st: &mut [u8], op: FpInsn, fpcr:u32) -> bool {
    use vetro_cpu::simd::fp;
    let FpInsn::VTwoMisc {half,scalar,q,u,a:true,sz,opcode:0b11101,rn,rd}=op else{return false};
    let f=if half {fp::H} else if sz {fp::D} else {fp::S};
    let width=if scalar {f.n} else if q {128} else {64};
    let pos=off::V as usize+16*rn as usize;
    let v=u128::from_le_bytes(st[pos..pos+16].try_into().unwrap());
    let mut result=0u128;
    let mut ctx=fp::Ctx::new(fpcr);
    let mask=((1u128<<f.n)-1) as u64;
    let mut bit=0;
    while bit<width {
        let x=(v>>bit) as u64 & mask;
        let y=if u {fp::rsqrt_estimate(f,x,&mut ctx)} else {fp::recip_estimate(f,x,&mut ctx)};
        result|=(y as u128)<<bit;
        bit+=f.n;
    }
    commit_vector(st,off::V as usize+16*rd as usize,result.to_le_bytes(),ctx.flags)
}

'''+s[a:]
s=s.replace('''        && rd32(st, off::FPCR) == 0
        && half_vector(st, op)''','''        && ((rd32(st, off::FPCR) == 0 && half_vector(st, op))
            || estimate(st, op, rd32(st, off::FPCR)))''')
s=s.replace('0x5e30d8e7, 0x1ee52800, 0x1e23c0a5, 0x1ee240a5,','''0x5e30d8e7, 0x1ee52800, 0x1e23c0a5, 0x1ee240a5,
                0x2ea1d8f0, 0x2ef9d8e7, 0x6ee1d8f0, 0x0ea1d8f0, 0x7ea1d8e7,''')
(src/'vetro-jit/src/helper.rs').write_text(s)
