from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/translate')
p=src/'vec.rs'
s=p.read_text()
a=s.index('            (false, 0b10000) => bin(self, ADD)')
s=s[:a]+'''            // SSHL / USHL on .2S and .4S. Each signed low byte in
            // Vm is an independent shift. Wasm masks shift counts, so
            // handle shifts beyond either end of the word explicitly.
            (_, 0b01000) if size == 2 => {
                let (x, count) = (t32(0), t32(1));
                self.vst_begin();
                self.f.v128_const(0, 0);
                for i in 0..if q { 4 } else { 2 } {
                    let lane = |r: u8| off::V + 16 * r as u32 + 4 * i;
                    let f = &mut self.f;
                    f.local_get(L_STATE).i32_load(lane(rn)).local_set(x);
                    f.local_get(L_STATE).i32_load(lane(rm));
                    f.i32_const(24).op(op::I32_SHL).i32_const(24).op(op::I32_SHR_S).local_set(count);
                    // In range, form both shifts and select by sign.
                    f.local_get(x).local_get(count).op(op::I32_SHL);
                    f.local_get(x).i32_const(0).local_get(count).op(op::I32_SUB);
                    f.op(if u { op::I32_SHR_U } else { op::I32_SHR_S });
                    f.local_get(count).i32_const(0).op(op::I32_GE_S).op(op::SELECT);
                    // Negative counts <= -32 replicate the sign for SSHL.
                    if u {
                        f.i32_const(0);
                    } else {
                        f.local_get(x).local_get(count).op(op::I32_AND).i32_const(31).op(op::I32_SHR_S);
                    }
                    f.local_get(count).i32_const(31).op(op::I32_ADD).i32_const(63).op(op::I32_LT_U);
                    f.op(op::SELECT).lane(v::I32X4_REPLACE_LANE, i as u8);
                }
                // The high lanes of a .2S result are already zero.
                self.vst_end(rd, true);
                true
            }
'''+s[a:]
p.write_text(s)
p=src/'fp.rs'
s=p.read_text().replace('ty: ty @ 0..=1, opcode: opcode @ 0..=2','ty: ty @ (0..=1 | 3), opcode: opcode @ 0..=2')
s=s.replace('if ty == 0 { (0xffff_ffff, 0x8000_0000) } else { (u64::MAX, 1 << 63) }','match ty { 3 => (0xffff,0x8000), 0 => (0xffff_ffff, 0x8000_0000), _ => (u64::MAX, 1 << 63) }')
s=s.replace('            // The optimized paths below assume 32 or 64 bits.', '''            FpInsn::VTwoMisc { half:true, scalar:false, q, u, a:true, opcode:0b01111, rn, rd, .. } => {
                // Vector half FNEG/FABS operate on sign bits even for sNaNs.
                let mask = if u { 0x8000_8000_8000_8000 } else { 0x7fff_7fff_7fff_7fff };
                self.vst_begin();
                self.vld(rn);
                self.f.v128_const(mask,mask).v(if u { v::XOR } else { v::AND });
                self.vst_end(rd,q);
                true
            }
            // The optimized paths below assume 32 or 64 bits.''')
s=s.replace('            | FpInsn::CondSel { ty: 3, .. }\n','')
s=s.replace('let mask: i64 = if ty == 0 { 0xffff_ffff } else { -1 };','let mask: i64 = match ty { 3 => 0xffff, 0 => 0xffff_ffff, _ => -1 };')
p.write_text(s)
p=Path('Vetro/crates/vetro-jit-native/tests/parity.rs')
s=p.read_text().replace('let insns: [(u32, &str); 66] = [','''let insns: [(u32, &str); 76] = [
        (0x2ea34441, "ushl v1.2s, v2.2s, v3.2s"),
        (0x6ea34421, "ushl v1.4s, v1.4s, v3.4s"),
        (0x0ea14441, "sshl v1.2s, v2.2s, v1.2s"),
        (0x4ea34441, "sshl v1.4s, v2.4s, v3.4s"),
        (0x2ef8f841, "fneg v1.4h, v2.4h"),
        (0x4ef8f821, "fabs v1.8h, v1.8h"),
        (0x1ee0c041, "fabs h1, h2"),
        (0x1ee14021, "fneg h1, h1"),
        (0x1ee34c41, "fcsel h1, h2, h3, mi"),
        (0x1ee35c41, "fcsel h1, h2, h3, pl"),''')
p.write_text(s)
