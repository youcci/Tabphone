from pathlib import Path
src=Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')
s=src.read_text()
a=s.index('        for (k, w) in prog.iter().enumerate()',s.index('fn mixed_runs_match_each_writeback_and_fault'))
b=s.index('        cases += 1;',a)
t=s[a:b].replace('for (k, w) in prog.iter().enumerate()', 'for (k, w) in words.iter().enumerate()').replace('            let want = run_interp', '''            cpu.sys.sctlr_el1 &= !sctlr::SA;
            if stack && offset == 0x103 { cpu.sys.sctlr_el1 |= sctlr::SA; }
            let want = run_interp''').replace('offset <= 0x1000','offset <= 0x1000 && !(stack && offset == 0x103)').replace('"seed {seed}, offset {offset}"','"seed {seed}, offset {offset}, stack {stack}"')
s=s[:a]+'''        for stack in [false, true] {
            let mut words = prog;
            if stack {
                words[0] = 0x9100003f; // mov sp, x1
                // Change only the memory base. The 8-byte writeback
                // must end a group to allow a fresh SP check.
                for word in &mut words[1..25] {
                    assert_eq!((*word >> 5) & 31, 9);
                    *word |= 31 << 5;
                }
            }
'''+t+'''        }
'''+s[b:]
src.write_text(s)
