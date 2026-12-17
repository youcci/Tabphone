from pathlib import Path
src=Path('sprint/counters.py').read_text().split("s=Path('rhythm/phase.py')")[0].replace('sprint/parallel.rs','hinge/parallel.rs').replace("resets wasm_bytes","resets wasm_bytes epochs_tlbi tlbi_partial discarded wrapped").replace('sprint/names.txt','hinge/fields.txt')
exec(src)
d=Path('Vetro/crates/vetro-jit/src/sys.rs')
s=Path('hinge/candidate.rs').read_text().replace('    pub epochs: u64,','    pub epochs: u64,\n    pub discarded:u64,\n    pub wrapped:u64,')
s=s.replace('mem: &mut [u8], base: usize) {\n        let bucket', 'mem: &mut [u8], base: usize) -> u64 {\n        let mut removed=0;\n        let bucket').replace('if va & RANGE == range {','if va & RANGE == range {\n                            removed+=1;').replace('            *bits != 0\n        });','            *bits != 0\n        });\n        removed')
s=s.replace('                c.jump_index.invalidate(range','                c.stats.discarded+=c.jump_index.invalidate(range').replace('self.cache.stats.epochs_tlbi += 1;', 'self.cache.stats.epochs_tlbi += 1;\n                self.cache.stats.wrapped+=mmu.tlb().invalidations_since(self.flushes).is_none() as u64;')
d.write_text(s)
