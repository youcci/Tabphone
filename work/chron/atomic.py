from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/translate.rs')
s=Path('ahead/release/translate.rs').read_text()
a=s.index('    // A cold atomic-only page')
b=s.index('        self.f.local_get(L_STATE).local_get(t64(4)).i32_const((SIZE_RMW',a)
s=s[:a]+'''    /// Select a writable slot in t32(2) for the aligned address in t64(4).
    /// LSE also needs read permission. The two tables can evict different
    /// pages, so check the read ways independently of the write ways.
    fn atomic_slot(&mut self, el: u8, total: u32, read: bool) {
        let f = &mut self.f;
        let slot = t32(2);
        let tag = t64(0);
        let write = area::tlb(el, true);
        let distance = area::tlb2(el, true) - write;
        tlb_offset(f, t64(4), el);
        f.op(op::I32_ADD).local_set(slot);
        f.local_get(t64(4)).i64_const((!0xfffu64 | (total as u64 - 1)) as i64).op(op::I64_AND);
        f.local_set(tag);
        f.block(BLOCK_EMPTY); // ready
        if read {
            f.block(BLOCK_EMPTY); // refill
            f.local_get(slot).i64_load(area::tlb(el, false)).local_get(tag).op(op::I64_NE);
            f.if_(BLOCK_EMPTY);
            f.local_get(slot).i64_load(area::tlb2(el, false)).local_get(tag).op(op::I64_NE).br_if(1);
            f.end();
        }
        let ready = u32::from(read);
        f.local_get(slot).i64_load(write).local_get(tag).op(op::I64_EQ).br_if(ready);
        f.local_get(slot).i64_load(write + distance).local_get(tag).op(op::I64_EQ);
        f.if_(BLOCK_EMPTY);
        f.local_get(slot).i32_const(distance as i32).op(op::I32_ADD).local_set(slot);
        f.br(ready + 1);
        f.end();
        if read {
            f.end();
        }
        // On every miss slot still names the primary entry, which the
        // host fills after checking both permissions and the RAM mapping.
        // Failure exits before the atomic operation or a monitor change.
''' +s[b:]
a=s.index('        self.tlb_hit(t64(4), total, area::tlb(el, false));')
b=s.index('        self.f.local_get(t32(2)).i64_load(write + 8)',a)
s=s[:a]+'''        self.atomic_slot(el, total, true);
''' +s[b:]
s=s.replace('''        self.tlb_hit(t64(4), total, tlb);
        self.refill_atomic(total);''','''        self.atomic_slot(sys.el, total, false);''')
assert 'refill_atomic' not in s
src.write_text(s)
