from pathlib import Path
src=Path('orbit/translate.rs').read_text()
i=src.index('impl Tx {\n    // Consecutive scalar')
j=src.index('        self.f.else_();\n        // A miss must retain',i)
p=Path('Vetro/crates/vetro-jit/src/translate.rs')
p.write_text(src[:i]+'''/// A plain, immediate-addressed transfer. Both offsets are relative to
/// the base on entry to this instruction, including pre/post indexing.
struct Transfer {
    size: u8,
    load: bool,
    simd: bool,
    rn: u8,
    offset: i64,
    advance: i64,
    rt: u8,
    second: Option<u8>,
}

impl Transfer {
    fn decode(insn: &Insn) -> Option<Self> {
        let (size, load, simd, rn, index, imm, rt, second) = match *insn {
            Insn::LdSt {
                size, op, addr: AddrMode::Imm { index, offset }, rt, rn, unpriv: false,
            } if op != MemOp::Prefetch => (size, op != MemOp::Store, false, rn, index, offset, rt, None),
            Insn::LdStPair { size, load, index, offset, rt, rt2, rn, .. } =>
                (size, load, false, rn, index, offset, rt, Some(rt2)),
            Insn::Simd(SimdInsn::Mem(VecMemInsn::Reg {
                scale, load, addr: AddrMode::Imm { index, offset }, rt, rn,
            })) => (scale, load, true, rn, index, offset, rt, None),
            Insn::Simd(SimdInsn::Mem(VecMemInsn::Pair { scale, load, index, offset, rt, rt2, rn })) =>
                (scale, load, true, rn, index, offset, rt, Some(rt2)),
            _ => return None,
        };
        // Integer data operands must be independent of base writeback.
        // Register 31 means SP for the base and XZR for the data.
        if !simd && rn != 31 && (rt == rn || second == Some(rn)) {
            return None;
        }
        let offset = if index == Index::Post { 0 } else { imm };
        let advance = if index == Index::Offset { 0 } else { imm };
        if rn == 31 && advance % 16 != 0 {
            return None;
        }
        Some(Self { size, load, simd, rn, offset, advance, rt, second })
    }
}

impl Tx {
    // All transfers must fit in one TLB entry for the same access type.
    // Preserve the order and width of every memory operation.
    fn memory_run(&mut self, bb: &Bb, start: usize) -> usize {
        let Some(sys) = self.sys else { return 0 };
        let ops = &bb.insns[start..];
        if !self.inline_tlb || self.rec.is_some() || ops.len() < 2 {
            return 0;
        }
        let Some(Transfer { load, rn, offset, .. }) = Transfer::decode(&ops[0]) else { return 0 };
        let (mut low, mut high) = (offset, offset);
        let mut align = 1i64;
        let mut advance = 0;
        let mut n = 0;
        for insn in ops {
            let Some(t) = Transfer::decode(insn) else { break };
            if t.load != load || t.rn != rn { break; }
            let w = 1i64 << t.size;
            let at = advance + t.offset;
            // Each transfer imposes a power-of-two alignment condition on
            // the initial base. Match the shared low bits, then round the
            // lower bound down in the strongest alignment class. Padding
            // never crosses a page on an aligned hit.
            if (at - low) & (w.min(align) - 1) != 0 { break; }
            let anchor = if w > align { at } else { low };
            let mask = w.max(align) - 1;
            let bottom = low.min(at) - ((low.min(at) - anchor) & mask);
            let end = high.max(at + if t.second.is_some() { 2 * w } else { w });
            if end - bottom > 4096 { break; }
            align = w.max(align);
            low = bottom;
            high = end;
            advance += t.advance;
            n += 1;
        }
        if n < 2 { return 0; }
        self.sp_check(rn);
        self.get_xsp(rn);
        let va = t64(4);
        self.f.i64_const(low).op(op::I64_ADD).local_set(va);
        let tlb = area::tlb(sys.el, !load);
        self.pair_hit(va, align as u32, (high - low) as u32, tlb);
        self.f.if_(BLOCK_EMPTY);
        let host = t32(2);
        self.f
            .local_get(host)
            .i64_load(tlb + 8)
            .local_get(va)
            .op(op::I64_ADD)
            .op(op::I32_WRAP_I64)
            .local_set(host);
        let mut delta = 0;
        for insn in &ops[..n] {
            let t = Transfer::decode(insn).unwrap();
            let width = 1u32 << t.size;
            for (j, r) in [Some(t.rt), t.second].into_iter().flatten().enumerate() {
                let at = (delta + t.offset - low) as u32 + j as u32 * width;
                if t.simd {
                    self.simd = true;
                    // Retain the same 64-bit halves used by ld_q and st_q.
                    let bytes = width.min(8);
                    for part in 0..(width / bytes) {
                        let v = Self::v_off(r, part == 1);
                        let addr = at + 8 * part;
                        if load {
                            self.f.local_get(L_STATE).local_get(host).i64_load_n(bytes, addr).i64_store(v);
                        } else {
                            self.f.local_get(host).local_get(L_STATE).i64_load(v).i64_store_n(bytes, addr);
                        }
                    }
                    if load && width < 16 { self.set_v_const(r, true, 0); }
                } else if load {
                    self.f.local_get(host).i64_load_n(width, at);
                    match *insn {
                        Insn::LdSt { op, .. } => self.extend_load(t.size, op),
                        Insn::LdStPair { signed: true, .. } =>
                            self.extend_load(t.size, MemOp::Load { signed: true, dst64: true }),
                        _ => {}
                    }
                    self.set_x(r);
                } else {
                    self.f.local_get(host);
                    self.get_x(r);
                    self.f.i64_store_n(width, at);
                }
            }
            delta += t.advance;
        }
        // A hit cannot fault or stop. On this path the intermediate bases
        // are private to the run, so commit only the final value.
        if advance != 0 {
            self.get_xsp(rn);
            self.f.i64_const(advance).op(op::I64_ADD);
            let ok = self.sp_ok;
            self.set_xsp(rn);
            self.sp_writeback(rn, ok, advance);
        }
'''+src[j:])
