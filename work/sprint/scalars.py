from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('sprint/mix.rs').read_text()
i=s.index('    // Linux exception frames')
j=s.index('        self.sp_check(rn);',i)
s=s[:i]+'''    // Consecutive scalar and pair accesses with the same base, width
    // and direction can share a translation, even for sparse offsets or
    // descending stack saves. Check the entire address range before
    // issuing any access. Individual transfers remain in program order.
    fn memory_run(&mut self, bb: &Bb, start: usize) -> usize {
        let Some(sys) = self.sys else {
            return 0;
        };
        let ops = &bb.insns[start..];
        if !self.inline_tlb || self.rec.is_some() || ops.len() < 2 {
            return 0;
        }
        let access = |insn: &Insn| match *insn {
            Insn::LdSt { size, op, addr: AddrMode::Imm { index: Index::Offset, offset }, rt, rn, unpriv: false }
                if op != MemOp::Prefetch && (op == MemOp::Store || rn == 31 || rn != rt) =>
            {
                Some((1u32 << size, op != MemOp::Store, rn, offset, rt, None))
            }
            Insn::LdStPair { size, load, signed: false, index: Index::Offset, offset, rt, rt2, rn }
                if !load || rn == 31 || (rn != rt && rn != rt2) =>
            {
                Some((1u32 << size, load, rn, offset, rt, Some(rt2)))
            }
            Insn::Simd(SimdInsn::Mem(VecMemInsn::Pair {
                scale: 4, load, index: Index::Offset, offset, rt, rt2, rn,
            })) => Some((16u32, load, rn, offset, rt, Some(rt2))),
            _ => None,
        };
        let Some((width, load, rn, mut low, _, _)) = access(&ops[0]) else {
            return 0;
        };
        let mut high = low;
        let mut n = 0;
        for insn in ops {
            let Some((w, l, r, o, _, second)) = access(insn) else { break; };
            if (w,l,r) != (width,load,rn) || (o-low) & (width as i64-1) != 0 {
                break;
            }
            let end = o + i64::from(width) * if second.is_some() {2} else {1};
            if high.max(end) - low.min(o) > 4096 { break; }
            low = low.min(o);
            high = high.max(end);
            n += 1;
        }
        if n < 2 {
            return 0;
        }
'''+s[j:]
i=s.index('    fn memory_run')
j=s.index('    /// Code of a base block.',i)
a=s[i:j].replace('i64_const(offset)','i64_const(low)').replace('2 * width * n as u32','(high-low) as u32')
a=a.replace('''for (i, insn) in pairs[..n].iter().enumerate() {
            let (_, _, _, _, a, b) = pair(insn).unwrap();
            for (j, r) in [a, b].into_iter().enumerate() {
                let at = (2 * i + j) as u32 * width;''','''for insn in &ops[..n] {
            let (_, _, _, offset, a, b) = access(insn).unwrap();
            for (j, r) in [Some(a), b].into_iter().flatten().enumerate() {
                let at = (offset-low) as u32 + j as u32 * width;''').replace('self.f.local_get(host).i64_load(at);','''self.f.local_get(host).i64_load_n(width, at);
                    if let Insn::LdSt { size, op, .. } = *insn {
                        self.extend_load(size, op);
                    }''').replace('self.f.i64_store(at);','self.f.i64_store_n(width, at);').replace('pairs[..n]','ops[..n]').replace('        self.inline_tlb = false;', '''        // A miss must retain each access's own PC, partial completion,
        // exceptions and write-watch stops.
        self.inline_tlb = false;''')
s=(s[:i]+a+s[j:]).replace('self.pair_run(bb, i)','self.memory_run(bb, i)')
(src/'translate.rs').write_text(s)
