from pathlib import Path
src=Path('drive/guard-helper.rs').read_text()
a=src.index('            Op::Accumulate(subtract) => {')
b=src.index('            Op::Step(sqrt)',a)
src=src[:a]+'''            Op::Accumulate(subtract) => {
                let acc = word(reg(rd) + 2 * j);
                let Some(v) = mul_add16(acc, x ^ if subtract { 0x8000 } else { 0 }, y, &mut flags) else {
                    return false;
                };
                v
            }
'''+src[b:]
a=src.index('// Read only the input lanes')
src=src[:a]+'''// x and y are finite. The product is exact. Use FastTwoSum to
// reject an inexact addition, even when only FPSR would differ.
#[inline]
fn mul_add16(acc: u16, x: u16, y: u16, flags: &mut u32) -> Option<u16> {
    if acc & 0x7c00 == 0x7c00 { return None; }
    let p = expand16(x) * expand16(y);
    let a = expand16(acc);
    let sum = a + p;
    let exact = if a.abs() >= p.abs() { sum - a == p } else { sum - p == a };
    exact.then(|| narrow16(sum, flags))
}

'''+src[a:]
src=src.replace('fn half_scalar(st: &mut [u8], op: FpInsn)', 'fn half_scalar(st: &mut [u8], op: FpInsn, x: u64)').replace('half_scalar(st, op)', 'half_scalar(st, op, x)')
a=src.index('    let finite = |rn: u8|')
b=src.index('        FpInsn::Cmp { ty: 3',a)
src=src[:a]+'''    let raw = |rn: u8| {
        let i = off::V as usize + 16 * rn as usize;
        u16::from_le_bytes([st[i], st[i + 1]])
    };
    let finite = |rn| {
        let h = raw(rn);
        (h & 0x7c00 != 0x7c00).then(|| expand16(h))
    };
    let mut flags = 0;
    let put = |st: &mut [u8], rd: u8, h: u16, flags| {
        commit_vector(st, off::V as usize + 16 * rd as usize, (h as u128).to_le_bytes(), flags);
        Some(0)
    };
    match op {
        FpInsn::Dp3 { ty: 3, neg_a, neg_n, ra, rn, rm, rd } => {
            let (n,m)=(raw(rn), raw(rm));
            if n & 0x7c00 == 0x7c00 || m & 0x7c00 == 0x7c00 {return None;}
            let h = mul_add16(raw(ra) ^ ((neg_a as u16) << 15), n ^ ((neg_n as u16) << 15), m, &mut flags)?;
            put(st,rd,h,flags)
        }
        FpInsn::Dp2 { ty: 3, opcode: 1, rn, rm, rd } => {
            let (n,m)=(finite(rn)?,finite(rm)?);
            if m == 0.0 {return None;}
            // After normalization a quotient of two half significands
            // has denominator below 4096. Its distance to an 11-bit
            // rounding boundary is either zero or far larger than a
            // binary64 ulp. An exact tie is representable in binary64.
            let h=narrow16(n / m, &mut flags);
            put(st,rd,h,flags)
        }
        FpInsn::FromInt { ty: 3, sf: false, unsigned, fbits: 0, rn, rd } => {
            let input=if rn==31 {0} else {x as u32};
            let v=if unsigned {f64::from(input)} else {f64::from(input as i32)};
            let h=narrow16(v,&mut flags);
            put(st,rd,h,flags)
        }
        FpInsn::VTwoMisc { half:true, scalar:true, a:false, u, opcode:29, rn, rd, .. } => {
            let input=raw(rn);
            let v=if u {f64::from(input)} else {f64::from(input as i16)};
            let h=narrow16(v,&mut flags);
            put(st,rd,h,flags)
        }
'''+src[b:]
src=src.replace('    let Insn::Simd(i) = vetro_cpu::decode(word) else {\n        panic!("env.simd with a non-SIMD instruction: {word:#010x}");\n    };','    let (i,io) = decoded(word);').replace('    let io = io(&i);\n    let st =','    let st =')
a=src.index('/// `env.simd(state, word')
src=src[:a]+'''// env.simd often sees the same few instructions for every pixel.
// Decoding and register usage depend only on the complete instruction
// word. The cache holds no guest data, addresses or floating-point state.
#[inline]
fn decoded(word:u32) -> (SimdInsn, Io) {
    type Entry = core::cell::Cell<Option<(u32,SimdInsn,Io)>>;
    thread_local! {
        static CACHE: [Entry; 256] = const { [const {Entry::new(None)}; 256] };
    }
    CACHE.with(|entries| {
        let slot=&entries[(word.wrapping_mul(0x9e3779b1)>>24) as usize];
        if let Some((tag,i,io))=slot.get() && word==tag {
            return (i,io);
        }
        let Insn::Simd(i) = vetro_cpu::decode(word) else {
            panic!("env.simd with a non-SIMD instruction: {word:#010x}");
        };
        let regs=io(&i);
        slot.set(Some((word,i,regs)));
        (i,regs)
    })
}

'''+src[a:]
src=src.replace('0x1ef8001f, 0x1ef07800,','''0x1ef8001f, 0x1ef07800,
                // Half-precision fused operations with both signs and aliases,
                // FDIV, and scalar GP and vector signed/unsigned conversions.
                0x1fc30b18, 0x1fc38b18, 0x1fe30b18, 0x1fe38b18, 0x1fc30b03, 0x1ef71b18,
                0x1ee20064, 0x1ee30064, 0x1ee203e4, 0x5e79dab5, 0x7e79da73,''')
src=src.replace('            cpu.x[3] = next();','            cpu.x[3] = if n%4==0 {next()} else {next() as i16 as u64};')
Path('Vetro/crates/vetro-jit/src/helper.rs').write_text(src)
