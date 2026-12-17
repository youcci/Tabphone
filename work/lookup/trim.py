from pathlib import Path
src=Path('lookup/lookupboth.rs').read_text()
s=src.replace('self.aligned_hit(addr,', 'self.data_hit(addr,')
k='    /// Like [`aligned_hit`](Self::aligned_hit) for `total`'
assert k in s
s=s.replace(k,'''    // User data frequently alternates between conflicting pages. In the
    // kernel, spend the extra probe bytes only on wide reads and vectors.
    // Grouped transfers amortize the probe across the entire run at either EL.
    fn data_hit(&mut self, addr: u32, bytes: u32, tlb: u32) {
        if tlb == area::tlb(1, true) && bytes < 16 || tlb == area::tlb(1, false) && bytes < 8 {
            self.tlb_hit(addr, bytes, tlb);
        } else {
            self.aligned_hit(addr, bytes, tlb);
        }
    }

    /// Like [`data_hit`](Self::data_hit) for `total`''').replace('Aligned hit in either way runs inline.', 'An aligned hit runs inline.')
Path('Vetro/crates/vetro-jit/src/translate.rs').write_text(s)
