from pathlib import Path
src=Path('relay/base/sys_parity.rs').read_text()
mark='fn compare_near_unmapped_page('
src=src.replace(mark,'''// Across a BLR, change both the return address and the stack pointer,
// then take a possible page fault in the callee. The exception handler
// skips the load, so execution must resume with the live frame intact.
#[test]
fn nested_link_and_stack_survive_faults_and_dispatcher_exits() {
    let prog = [
        0x910003f1, // mov x17, sp
        0x9100003f, // mov sp, x1
        0x100000fd, // adr x29, callee
        0xd63f03a0, // loop: blr x29
        0x8b080042, // add x2, x2, x8
        0xd1000673, // sub x19, x19, #1
        0xb5ffffb3, // cbnz x19, loop
        0x9100023f, // mov sp, x17
        0x14000000, // b .
        0xd10043ff, // callee: sub sp, sp, #16
        0xaa1e03fb, // mov x27, x30
        0xf94013e8, // ldr x8, [sp, #32]
        0x910003e3, // mov x3, sp
        0x910043ff, // add sp, sp, #16
        0xd65f03c0, // ret
    ];
    for shared in [true, false] {
        SHARED.set(Some(shared));
        CFG.set(Some((1, 1, true)));
        compare_near_unmapped_page(&prog, &[0x100,0xff0]);
        SHARED.set(None);
        CFG.set(None);
    }
}

'''+mark)
Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs').write_text(src)
