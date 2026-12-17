from pathlib import Path
src=Path('engine/base/pre-index.rs').read_text()
s=src.replace('struct JumpIndex(Box<[u64]>);','''struct JumpIndex {
    words: Box<[u64]>,
    // Each nonempty word occurs exactly once. Many broadcasts target
    // ranges that contain no code on this core.
    active: Box<[Vec<usize>]>,
}''')
s=s.replace('Self(vec![0; Self::WORDS * Self::BUCKETS].into_boxed_slice())','''Self {
            words: vec![0; Self::WORDS * Self::BUCKETS].into_boxed_slice(),
            active: vec![Vec::new(); Self::BUCKETS].into_boxed_slice(),
        }''')
s=s.replace('''        self.0[Self::bucket(pc) * Self::WORDS + pair / 64] |= 1u64 << (pair & 63);''','''        let bucket = Self::bucket(pc);
        let i = pair / 64;
        let word = &mut self.words[bucket * Self::WORDS + i];
        if *word == 0 {
            self.active[bucket].push(i);
        }
        *word |= 1u64 << (pair & 63);''')
s=s.replace('''        for (i, bits) in self.0[at..at + Self::WORDS].iter_mut().enumerate() {''','''        let words = &mut self.words[at..at + Self::WORDS];
        self.active[bucket].retain(|&i| {
            let bits = &mut words[i];''')
s=s.replace('''                    *bits &= !(1u64 << j);
                }
            }
        }
    }
}''','''                    *bits &= !(1u64 << j);
                }
            }
            *bits != 0
        });
    }
}''')
a=s.index('            let ranges: Option<Vec<u64>> =')
b=s.index('                self.cache.stats.tlbi_partial += 1;',a)
s=s[:a]+'''            // Consecutive TLBIs for pages in one mapping are common.
            // Keep the first 1 GiB range inline. Allocate only when a
            // different range actually appears in the invalidation log.
            let mut first = None;
            let mut ranges = Vec::new();
            if granule_4k && let Some(mut log) = mmu.tlb().invalidations_since(self.flushes)
                && log.all(|invalidation| match invalidation {
                    Inval::Va(va) => {
                        let range = va & RANGE;
                        if *first.get_or_insert(range) != range {
                            ranges.push(range);
                        }
                        true
                    }
                    Inval::All => false,
                })
                && let Some(range) = first
            {
                if ranges.is_empty() {
                    self.invalidate_ranges(&[range]);
                } else {
                    ranges.push(range);
                    ranges.sort_unstable();
                    ranges.dedup();
                    self.invalidate_ranges(&ranges);
                }
'''+s[b:]
s=s.replace('''            assert!(mem == reference, "bad invalidation after round {i}");''','''            assert!(mem == reference, "bad invalidation after round {i}");
            let bucket = JumpIndex::bucket(range);
            let start = bucket * JumpIndex::WORDS;
            let mut active = c.jump_index.active[bucket].clone();
            active.sort_unstable();
            let expected: Vec<_> = (0..JumpIndex::WORDS)
                .filter(|&j| c.jump_index.words[start+j] != 0).collect();
            assert_eq!(active, expected);''')
assert 'let words = &mut self.words[at' in s
Path('Vetro/crates/vetro-jit/src/sys.rs').write_text(s)
