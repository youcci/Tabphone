from pathlib import Path
src=Path('Vetro/crates/vetro-cpu/src')
p=src/'simd/int.rs'
s=p.read_text().replace('    if bit(w, 21) && bit(w, 10) {','''    // FP16 three same and two-register miscellaneous encodings.
    if m(w, 0x0060_c400, 0x0040_0400) || m(w, 0x007e_0c00, 0x0078_0800) {
        return fpinsn::decode_vec(w);
    }
    if bit(w, 21) && bit(w, 10) {''').replace('(true, 0b01100 | 0b01101 | 0b01111) => fpinsn::decode_vec(w)','(_, 0b01100 | 0b01101 | 0b01111) => fpinsn::decode_vec(w)')
p.write_text(s)
p=src/'simd/fpinsn.rs'
s=p.read_text()
variants=['VThreeSame','VTwoMisc','VPairScalar','VFixed','VIndexed','VAcross']
for v in variants:
 s=s.replace('    '+v+' {\n','    '+v+' {\n        half: bool,\n'+('        q: bool,\n' if v=='VAcross' else ''))
 s=s.replace('FpInsn::'+v+' { ','FpInsn::'+v+' { half, '+('q, ' if v=='VAcross' else ''))
s=s.replace('    let vec_ok = scalar || !(sz && !q);','')
s=s.replace('        } else {\n            return Insn::Undefined; // half precision (FP16)','        } else if immh & 2 != 0 {\n            (false, 16)\n        } else {\n            return Insn::Undefined;')
s=s.replace('        let fbits = (2 * esize - immhb) as u8;','        let half = esize == 16;\n        let fbits = (2 * esize - immhb) as u8;')
s=s.replace('if !a || u && opcode != 0b1001','if !a && sz || u && opcode != 0b1001')
s=s.replace('        let rm = ((mb << 4) | field(w, 19, 16)) as u8;\n        let index = if sz {','''        let half = !a;
        let rm = (field(w, 19, 16) | if half { 0 } else { mb << 4 }) as u8;
        let index = if half {
            (h << 2) | (l << 1) | mb
        } else if sz {''')
s=s.replace('        if !u {\n            return Insn::Undefined;\n        }\n        if scalar {','        let half = !u;\n        if half && sz { return Insn::Undefined; }\n        if scalar {')
s=s.replace('if sz || !q || !matches!(opcode, 0b01100 | 0b01111)','if sz || !q && !half || !matches!(opcode, 0b01100 | 0b01111)')
s=s.replace('    // Three same (opcode 11xxx).','''    // FP16 uses separate class encodings but the same operations.
    let three_h = m(w, 0x0060_c400, 0x0040_0400);
    let two_h = m(w, 0x007e_0c00, 0x0078_0800);
    let half = three_h || two_h;
    let sz = sz && !half;
    let vec_ok = scalar || !sz || q;
    // Three same (opcode 11xxx).''')
s=s.replace('if bit(w, 21) && bit(w, 10) {\n        let opcode = field(w, 15, 11) as u8;', '''if three_h || bit(w, 21) && bit(w, 10) {
        let opcode = field(w, 15, 11) as u8 | if three_h { 0b11000 } else { 0 };''')
s=s.replace('    if field(w, 21, 17) == 0b10000 && field(w, 11, 10) == 0b10 {\n        let opcode = field(w, 16, 12) as u8;', '''    if two_h || field(w, 21, 17) == 0b10000 && field(w, 11, 10) == 0b10 {
        let opcode = field(w, 16, 12) as u8;
        if two_h && (matches!(opcode, 0b10110 | 0b10111) || a && opcode == 0b11100) {
            return Insn::Undefined;
        }''')
s=s.replace('let f = if sz { D } else { S };','let f = if half { H } else if sz { D } else { S };')
s=s.replace('two_misc(cpu, scalar, q, u, a, sz, opcode, rn, rd, ctx)','two_misc(cpu, scalar, q, u, a, half, sz, opcode, rn, rd, ctx)')
s=s.replace('    a: bool,\n    sz: bool,\n    opcode: u8,\n    rn: u8,','    a: bool,\n    half: bool,\n    sz: bool,\n    opcode: u8,\n    rn: u8,')
a=s.index('            // Tree reduction:')
b=s.index('            put(cpu, rd, r);',a)
s=s[:a]+'''            // Reduce adjacent pairs, then the two half-vectors.
            let v = cpu.v[rn as usize];
            let f = if half { H } else { S };
            let op = |x, y, ctx: &mut Ctx| fp::max_min(f, x, y, !a, max_num, ctx);
            let four = |i, ctx: &mut Ctx| {
                let lo = op(elem(v, i, f.n), elem(v, i + 1, f.n), ctx);
                let hi = op(elem(v, i + 2, f.n), elem(v, i + 3, f.n), ctx);
                op(lo, hi, ctx)
            };
            let mut r = four(0, ctx);
            if q && half { r = op(r, four(4, ctx), ctx); }
'''+s[b:]
p.write_text(s)
p=Path('Vetro/crates/vetro-jit/src/translate/fp.rs')
s=p.read_text().replace('            FpInsn::Dp2 { ty: 3, .. }','            '+'\n            | '.join('FpInsn::'+v+' { half: true, .. }' for v in variants)+'\n            | FpInsn::Dp2 { ty: 3, .. }').replace('q, u, a: true, sz, opcode, rn, rd }','q, u, a: true, sz, opcode, rn, rd, .. }')
p.write_text(s)
p=src/'exec.rs'
s=p.read_text()
s=s[:s.rfind('}')]+'''
    #[test]
    fn fp16_icon_vectors() {
        let (mut c, mut m) = setup();
        c.v[12] = 0x4000_bc00_0000_3c00;
        c.v[10] = 0x3c00_bc00_3c00_0000;
        step(&mut c, &mut m, 0x2eca2580).unwrap(); // fcmgt v0.4h, v12.4h, v10.4h
        assert_eq!(c.v[0], 0xffff_0000_0000_ffff);
        c.v[1] = 0x3c00_3c00_3c00_3c00_bc00_4000_4000_0000;
        c.v[2] = 0x4000_0000_0000_0000_0000_0000_0000_0000;
        step(&mut c, &mut m, 0x4e421420).unwrap(); // fadd v0.8h, v1.8h, v2.8h
        assert_eq!(c.v[0], 0x4200_3c00_3c00_3c00_bc00_4000_4000_0000);
        step(&mut c, &mut m, 0x0f329820).unwrap(); // fmul v0.4h, v1.4h, v2.h[7]
        assert_eq!(c.v[0], 0xc000_4400_4400_0000);
        step(&mut c, &mut m, 0x0ef8f820).unwrap(); // fabs v0.4h, v1.4h
        assert_eq!(c.v[0], 0x3c00_4000_4000_0000);
        step(&mut c, &mut m, 0x4e30f820).unwrap(); // fmaxv h0, v1.8h
        assert_eq!(c.v[0], 0x4000);
        step(&mut c, &mut m, 0x5e30d820).unwrap(); // faddp h0, v1.2h
        assert_eq!(c.v[0], 0x4000);
    }
}
'''
p.write_text(s)
