from pathlib import Path
import shutil
p=Path('Vetro/crates/vetro-jit/src/sys.rs')
orig=Path('perf/sys.rs')
if not orig.exists():shutil.copyfile(p,orig)
s=orig.read_text().replace('struct Cache<M> {','''// Group jump cache pairs by VA range. A TLBI used to inspect all
// 32K slots for each address invalidation, on every virtual CPU.
// One bit per pair covers both ways, even when install_jc moves one
// into the other way. Hash collisions add candidates, never misses.
struct JumpIndex(Box<[u64]>);

impl JumpIndex {
    const WORDS: usize = area::JC_ENTRIES as usize / 128;
    const BUCKETS: usize = 256;

    fn new() -> Self {
        Self(vec![0; Self::WORDS * Self::BUCKETS].into_boxed_slice())
    }

    fn bucket(va: u64) -> usize {
        let v = (va & RANGE) >> 30;
        ((v ^ (v >> 8) ^ (v >> 16) ^ (v >> 24)) as usize) & (Self::BUCKETS - 1)
    }

    fn insert(&mut self, pc: u64) {
        let pair = ((pc >> 3) as usize) & (area::JC_ENTRIES as usize / 2 - 1);
        self.0[Self::bucket(pc) * Self::WORDS + pair / 64] |= 1u64 << (pair & 63);
    }

    fn invalidate(&mut self, range: u64, mem: &mut [u8], base: usize) {
        let bucket = Self::bucket(range);
        let at = bucket * Self::WORDS;
        for (i, bits) in self.0[at..at + Self::WORDS].iter_mut().enumerate() {
            let mut candidates = *bits;
            while candidates != 0 {
                let j = candidates.trailing_zeros() as usize;
                candidates &= candidates - 1;
                let pair = base + (64 * i + j) * 32;
                let mut keep = false;
                for e in [pair, pair + 16] {
                    if state::read_u32(mem, e, 8) != 0 {
                        let va = state::read_u64(mem, e, 0);
                        if va & RANGE == range {
                            mem[e..e + 16].fill(0);
                        } else if Self::bucket(va) == bucket {
                            keep = true;
                        }
                    }
                }
                if !keep {
                    *bits &= !(1u64 << j);
                }
            }
        }
    }
}

struct Cache<M> {
    jump_index: JumpIndex,''').replace('            blocks: FastMap::default(),','            jump_index: JumpIndex::new(),\n            blocks: FastMap::default(),').replace('        let (e, second) = self.jc_ways(pc);','        self.jump_index.insert(pc);\n        let (e, second) = self.jc_ways(pc);')
a=s.index('        for i in 0..area::JC_ENTRIES as usize {')
b=s.index('\n    }',a)
s=s[:a]+'''        for &range in ranges {
            self.cache.jump_index.invalidate(range, m, at + area::JC as usize);
        }'''+s[b:]
a=s.index('/// The known blocks, separate')
b=s.index('// Group jump',a)
c=s.index('struct Cache<M> {',b)
s=s[:a]+s[b:c]+s[a:b]+s[c:]
p.write_text(s)
