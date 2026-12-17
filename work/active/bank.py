from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
prev=Path('active/prebank')
s=(prev/'state.rs').read_text().replace('Split each kernel table','Split each translation table').replace('pub const fn entries(el: u8) -> u32 {\n        if el == 0 { TLB_ENTRIES } else { TLB_ENTRIES / 2 }','pub const fn entries(_el: u8) -> u32 {\n        TLB_ENTRIES / 2').replace('    pub const SIZE: u32 = VBAR_EL1 + 16;', '''    /// Offset of the current EL0 bank, also used for unprivileged copies.
    pub const USER_BASE: u32 = VBAR_EL1 + 12;
    pub const SIZE: u32 = VBAR_EL1 + 16;''')
(src/'state.rs').write_text(s)
s=(prev/'translate.rs').read_text().replace('''    if el == 1 {
        f.local_get(0).i32_load(area::KERNEL_BASE).op(op::I32_ADD);
    }''','''    let offset = if el == 1 { area::KERNEL_BASE } else { area::USER_BASE };
    f.local_get(0).i32_load(offset).op(op::I32_ADD);''')
(src/'translate.rs').write_text(s)
s=(prev/'sys.rs').read_text().replace('    pub jc_probes: u64,','''    pub jc_probes: u64,
    /// Jump-cache hits on the first fetch after an in-region TTBR change.
    pub regime_probes: u64,''').replace('''    /// EL0, followed by two independent EL1 table pairs. The kernel
    /// frequently alternates between its trampoline and full mappings.
    groups: [TlbGroup; 6],''','''    /// EL0 and EL1 table pairs, followed by their alternate pairs.
    /// Keep a second user mapping for temporary kernel copies.
    groups: [TlbGroup; 8],
    user_alt: bool,''').replace('            kernel_alt: false,','            user_alt: false,\n            kernel_alt: false,')
a=s.index('        if el == 0 {',s.index('    fn group(&self'))
b=s.index('\n    }',a)
s=s[:a]+'''        let alt = if el == 0 { self.user_alt } else { self.kernel_alt };
        el as usize * 2 + if alt { 4 } else { 0 }'''+s[b:]
s=s.replace('((g / 2).min(1) as u8, (g % 2) as u8)', '(((g / 2) % 2) as u8, (g % 2) as u8)')
a=s.index('        // Bound by the upper table base')
b=s.index('        for (h, key)',a)
s=s[:a]+'''        // User copies alternate between lower table bases. Kernel
        // transitions alternate between the trampoline and full upper
        // mappings. Each EL has two banks, each tagged by both bases.
        let (key, offset, alt) = if el == 0 {
            (self.lo,area::USER_BASE,&mut self.user_alt)
        } else {
            (self.hi,area::KERNEL_BASE,&mut self.kernel_alt)
        };
        if self.groups[first+el].key.is_some_and(|k| k != key) {
            *alt = !*alt;
            first ^= 4;
        }
        state::write_u32(mem, self.at, offset, bank_offset(first) as u32);
'''+s[b:]
s=s.replace('        self.groups[0].key == Some(self.lo) && self.groups[1].key == Some(self.hi)','''        let first = self.group(0);
        self.groups[first].key == Some(self.lo) && self.groups[first+1].key == Some(self.hi)''')
s=s.replace('        self.cache.kernel_alt = false;', '''        self.cache.user_alt = false;
        state::write_u32(m, at, area::USER_BASE, 0);
        self.cache.kernel_alt = false;''')
s=s.replace('        let mut in_jit = false;', '        let mut in_jit = false;\n        let mut switched = false;')
s=s.replace('            let ctx = self.cache.ctx(fl, pc);\n            let missed', '            let after_switch = core::mem::take(&mut switched);\n            let ctx = self.cache.ctx(fl, pc);\n            let missed')
s=s.replace('                    self.cache.stats.jc_probes += 1;', '                    self.cache.stats.jc_probes += 1;\n                    self.cache.stats.regime_probes += after_switch as u64;')
s=s.replace('regs = self.switch_regime(cpu);','regs = self.switch_regime(cpu);\n                    switched = true;')
s=s.replace('fn user_copy_rebinds_only_after_a_valid_access_and_drops_stale_entries()', 'fn user_copy_rebinds_only_after_a_valid_access_and_isolates_banks()')
s=s.replace('''        assert_eq!(state::read_u64(&mem, old, 0), area::TLB_INVALID);
        assert_eq!(state::read_u64(&mem, new, 0), 0x2000);''','''        let bank=state::read_u32(&mem,at,area::USER_BASE) as usize;
        assert_eq!(bank,area::BANK_STRIDE as usize);
        assert_eq!(state::read_u64(&mem,old+bank,0), area::TLB_INVALID);
        assert_eq!(state::read_u64(&mem, new+bank, 0), 0x2000);
        assert_eq!(state::read_u64(&mem,old,0),0x1000);
        host.cache.lo=0x4000;
        host.cache.bind_tables(&mut mem,0);
        assert_eq!(state::read_u32(&mem,at,area::USER_BASE),0);
        assert_eq!(state::read_u64(&mem, old, 0), area::TLB_INVALID);''')
(src/'sys.rs').write_text(s)
s=(prev/'sys_parity.rs').read_text().replace('''        // The runs after each MSR TTBR0 find their regions again without the
        // MMU (remembered fetch translations, ADR 0041).
        assert!(s.memo_hits > rounds, "seed {seed}: fetch translations not remembered: {s:?}");''','''        // A TTBR0 change does not change the TTBR1 instruction context.
        // Count direct post-switch hits too. Those bypass the memo entirely.
        assert!(s.memo_hits + s.regime_probes > rounds, "seed {seed}: fetch translations not remembered: {s:?}");''')
Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs').write_text(s)
