from pathlib import Path
src=Path('lookup/base/translate.rs').read_text()
a=src.index('        // A conflicting page can displace an entire stack frame')
b=src.index('        self.in_page(va,',a)
h='''    /// Check both aligned ways before calling a memory helper. A miss in
    /// the first way already left the bank and slot in t32(2). The same
    /// slot in the second table is a fixed displacement away. Select the
    /// matching entry without moving tags or changing invalidation lists.
    fn aligned_hit(&mut self, addr: u32, bytes: u32, tlb: u32) {
        self.tlb_hit(addr, bytes, tlb);
        let distance = area::tlb2(0, false) - area::tlb(0, false);
        let f = &mut self.f;
        f.if_(ValType::I32 as u8).i32_const(1).else_();
        f.local_get(t32(2)).i32_const(distance as i32).op(op::I32_ADD).local_tee(t32(2)).i64_load(tlb);
        f.local_get(addr).i64_const((!0xfffu64 | (bytes as u64 - 1)) as i64).op(op::I64_AND);
        f.op(op::I64_EQ).end();
    }

'''
for name,ld,st,pair in [('lookupboth',True,True,True),('lookupread',True,False,True),('lookuppair',False,False,True)]:
 s=src[:a]+'''        self.aligned_hit(va, align as u32, tlb);
'''+src[b:]
 if ld:s=s.replace('            // Hit in the TLB of aligned accesses: inline; otherwise','            // Aligned hit in either way runs inline. Fall back to').replace('            // `rt.ld<el>_<n>` (unaligned TLB, host).','            // `rt.ld<el>_<n>` for unaligned accesses and misses.').replace('            self.tlb_hit(addr, bytes, tlb);','            self.aligned_hit(addr, bytes, tlb);',1)
 if st:s=s.replace('            self.tlb_hit(addr, bytes, tlb);','            self.aligned_hit(addr, bytes, tlb);',1)
 if pair:s=s.replace('        self.tlb_hit(addr, align, tlb);','        self.aligned_hit(addr, align, tlb);')
 s=s.replace('    /// Like [`tlb_hit`](Self::tlb_hit) for `total` bytes',h+'    /// Like [`aligned_hit`](Self::aligned_hit) for `total` bytes')
 Path('lookup/'+name+'.rs').write_text(s)
