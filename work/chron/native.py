from pathlib import Path
p=Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')
s=Path('chron/sys_parity.rs').read_text()
i=s.index('/// Access one Normal page through two different top-byte')
s=s[:i]+'''/// The two tagged aliases compete in the read and write tables. Check
/// hits with different ways, monitor updates and failing alignment or
/// translation on the next atomic. Seed 2 selects the parallel JIT.
#[test]
fn conflicting_atomics_preserve_faults_and_monitors() {
    let prog = [
        0xaa0103e2, // mov x2, x1
        0xf2f68002, // movk x2, #0xb400, lsl #48
        0xf8e30024, // ldaddal x3, x4, [x1]
        0xf9400045, // ldr x5, [x2]
        0xf8230026, // ldadd x3, x6, [x1]
        0xf9000046, // str x6, [x2]
        0xf8230047, // ldadd x3, x7, [x2]
        0xc85f7c28, // ldxr x8, [x1]
        0x91000508, // add x8, x8, #1
        0xc8097c28, // stxr w9, x8, [x1]
        0x9100402a, // add x10, x1, #16
        0xf823014b, // ldadd x3, x11, [x10]
        0xd1000673, // sub x19, x19, #1
        0xb5fffeb3, // cbnz x19, #-44
        0x14000000, // b .
    ];
    CFG.set(Some((1, 1, true)));
    for el in [0, 1] {
        compare_near_unmapped_page_with(el, &prog, &[0x100, 0xff0, 0xff8, 0xfff], |cpu| {
            cpu.sys.tcr_el1 |= 1 << 37;
        });
    }
    CFG.set(None);
}

''' +s[i:]
s=s.replace('''            let (got, s) = run_jit(cpu.clone(), &ram, seed);
            assert_eq!(got, want, "seed {seed}, offset {offset}");''','''            let jit_seed = if prog.contains(&0xf8e30024) { 2 } else { seed };
            let (got, s) = run_jit(cpu.clone(), &ram, jit_seed);
            assert_eq!(got, want, "seed {seed}, offset {offset}");''')
p.write_text(s)
s=s.replace('let jit_seed = if prog.contains(&0xf8e30024) { 2 } else { seed };','let jit_seed = force_seed.unwrap_or(seed);')
s=s.replace('compare_near_unmapped_page_with(el, &prog, &[0x100, 0xff0, 0xff8, 0xfff], |cpu| {','compare_page_cases(el, &prog, &[0x100, 0xff0, 0xff8, 0xfff], Some(2), |cpu| {')
s=s.replace('''fn compare_near_unmapped_page_with(el: u8, prog: &[u32], offsets: &[u64], prepare: impl Fn(&mut Cpu)) {''','''fn compare_near_unmapped_page_with(el: u8, prog: &[u32], offsets: &[u64], prepare: impl Fn(&mut Cpu)) {
    compare_page_cases(el, prog, offsets, None, prepare)
}

fn compare_page_cases(el: u8, prog: &[u32], offsets: &[u64], force_seed: Option<u64>, prepare: impl Fn(&mut Cpu)) {''')
p.write_text(s)
