from pathlib import Path
src=Path('pathopt/start/sys_parity.rs').read_text()
a=src.index('    let mut cases = 0;',src.index('fn scalar_runs_keep_the_first_fault'))
b=src.index('/// Mixed widths and post',a)
t=src[a:b].replace('for offset in [0xff0, 0xff1]','for &offset in offsets').replace('            assert!(want.events.len() >= 40);','''            if offset < 0xff0 {
                assert!(want.events.is_empty());
            } else {
                assert!(want.events.len() >= 40);
            }''')
s=src[:a]+'''    compare_near_unmapped_page(&prog, &[0xff0, 0xff1]);
}

/// The odd path is the only one touching X4, X5, X6, X9, X10 and X11.
/// Exercise both arms of the memory check, including a fault after the
/// first pair has already advanced X9. The next trip skips the block.
#[test]
fn conditional_registers_survive_skips_and_partial_loads() {
    let prog = [
        0x1000003b, // adr x27, loop (the fault handler clobbers x28)
        0x360000f3, // loop: tbz x19, #0, skip
        0xaa0103e9, // mov x9, x1
        0xa8c11524, // ldp x4, x5, [x9], #16
        0xf9400126, // ldr x6, [x9]
        0xa940ad2a, // ldp x10, x11, [x9, #8]
        0x8b0500c6, // add x6, x6, x5
        0xf81f8126, // stur x6, [x9, #-8]
        0x8b0300e7, // skip: add x7, x7, x3
        0xd1000673, // sub x19, x19, #1
        0xb4000053, // cbz x19, end
        0xd61f0360, // br x27
        0x14000000, // end: b .
    ];
    compare_near_unmapped_page(&prog, &[0x100, 0x101, 0xff0, 0xff1]);
}

fn compare_near_unmapped_page(prog: &[u32], offsets: &[u64]) {
'''+t+src[b:]
Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs').write_text(s)
