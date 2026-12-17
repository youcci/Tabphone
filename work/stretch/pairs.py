from pathlib import Path
src=Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')
s=Path('stretch/preclose/sys_parity.rs').read_text()
a=s.index("/// The jump cache's second way (ADR 0041):")
b=s.index('/// Chaining (ADR 0049):',a)
t="""/// Two deliberately colliding PCs in each TTBR0, called from a kernel
/// loop switching tables at every round. The folded index cancels the
/// 128 KiB displacement against the extra eight bytes. The two tables
/// have separate pairs. Both ways must remain usable after warmup.
#[test]
fn jump_cache_second_way_checks_the_context() {
"""+s[s.index('    const K:',a):b]
t=t.replace('0x8040','0x20048').replace('0x8000','0x20000').replace('ua8 + 0x40','ua8 + 0x48').replace('ub8 + 0x40','ub8 + 0x48').replace('l3 + 8 * 8','l3 + 32 * 8').replace('ua8','ua32').replace('ub8','ub32').replace('code8','code32')
t=t.replace('assert!(s.jit_steps > 1000 && s.resolves > 100, "seed {seed}: not run in regions: {s:?}");','''assert!(s.jit_steps > 1000 && s.regime_switches > 200, "seed {seed}: {s:?}");
        assert!(s.resolves < 100 && s.jc_evicts == 0, "seed {seed}: lost a way: {s:?}");''')
src.write_text(s[:a]+t+s[b:])
p=Path('Vetro/crates/vetro-jit/src/sys.rs')
s=p.read_text()
idx=s.index('    fn same_library_entry_survives_context_and_image_switches()')
s=s[:idx]+'''    fn jump_pair_checks_full_context_even_when_tags_hash_together() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut m = vec![0; 16 + area::SIZE as usize];
        let pc = 0x180000040;
        let a = 1 << CTX_SHIFT;
        let b = a + area::JC_ENTRIES;
        let miss = b + area::JC_ENTRIES;
        assert_eq!(c.jc_ways(pc, a), c.jc_ways(pc, b));
        c.install_jc(&mut m, pc, a, 0x103);
        c.install_jc(&mut m, pc, b, 0x207);
        assert_eq!(c.probe_jc(&m, pc, a), Some(3));
        assert_eq!(c.probe_jc(&m, pc, b), Some(7));
        assert_eq!(c.probe_jc(&m, pc, miss), None);
        let (first, _) = c.jc_ways(pc, b);
        state::write_u32(&mut m, first, 8, 0);
        c.install_jc(&mut m, pc, miss, 0x309);
        assert_eq!(c.probe_jc(&m, pc, a), Some(3));
        assert_eq!(c.probe_jc(&m, pc, b), None);
        assert_eq!(c.probe_jc(&m, pc, miss), Some(9));
    }

    #[test]
'''+s[idx:]
a=s.index('    /// The jump cache keeps three regions')
b=s.index('    #[test]',a)
s=s[:a]+'''    /// Keep three regions that collided in the old 8192-entry PC index.
'''+s[b:]
p.write_text(s)
