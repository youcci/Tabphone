from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
f=src/'sys.rs'
s=f.read_text()
a=s.index('    /// The cold front counts every entry')
s=s[:a]+'''    #[test]
    fn jump_range_index_matches_full_scan() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut mem = vec![0u8; 16 + area::SIZE as usize];
        let base = c.at + area::JC as usize;
        let mut seed = 0xfeeb_d00d_1234_5678u64;
        for i in 0..96 {
            for _ in 0..300 {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                // Exercise both ways and frequent hash collisions.
                let pc = ((seed >> 40 & 31) * 257 << 30) | (seed & 0x1_fffc);
                c.install_jc(&mut mem, pc, 7, 0x103);
            }
            let range = ((i & 31) * 257) << 30;
            let mut reference = mem.clone();
            for entry in reference[base..base + (area::JC_ENTRIES * 16) as usize].chunks_exact_mut(16) {
                if state::read_u64(entry, 0, 0) & RANGE == range {
                    entry.fill(0);
                }
            }
            c.jump_index.invalidate(range, &mut mem, base);
            assert!(mem == reference, "bad invalidation after round {i}");
        }
    }

'''+s[a:]
f.write_text(s)
f=src/'translate.rs'
s=f.read_text()
a=s.index('    /// With counting off')
s=s[:a]+'''    #[test]
    fn scalar_lse_requires_parallel_ram() {
        let sys = SysTarget {
            el: 0, tbi0: true, tbi1: false, spsel: false,
            fp: true, cntk: 3, yields: false, parallel: true,
        };
        let single = SysTarget { parallel: false, ..sys };
        let mut blocks = Vec::new();
        for size in 0..4 {
            for encoding in [0x08a07c00, 0x08e0fc00, 0x38200000, 0x38e01000,
                             0x38202000, 0x38203000, 0x38208000] {
                let w = encoding | size << 30 | 3 << 16 | 2 << 5 | 1;
                let insn = decode(w);
                assert!(matches!(insn, Insn::Lse { .. }));
                assert_eq!(kind_in(&insn, Some(sys)), Kind::Linear);
                assert_eq!(kind_in(&insn, Some(single)), Kind::Unsupported);
                assert_eq!(kind_in(&insn, None), Kind::Unsupported);
                blocks.push(Region::linear(0x400000, vec![w, 0xd65f03c0], Some(sys)));
            }
        }
        for word in [0x38204000, 0x38205000, 0x38206000, 0x38207000, 0x48207c00] {
            assert_eq!(kind_in(&decode(word), Some(sys)), Kind::Unsupported);
        }
        validate(&module(&blocks, MemoryImport { min: 1, shared_max: Some(65536) }));
    }

'''+s[a:]
f.write_text(s)
