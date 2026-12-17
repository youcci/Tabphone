// A self-loop nested in a region with an outer backward branch and a
// forward conditional skip. The inner load can fault on every iteration.
// Vary dispatch budgets and compare the precise PC, NZCV, and event times.
#[test]
fn nested_branches_preserve_limits_and_faults() {
    let prog = [
        0xd28000a3, // outer: mov x3, #5
        0xf940082b, // inner: ldr x11, [x1, #16]
        0xf1000463, // subs x3, x3, #1
        0x54ffffc1, // b.ne inner
        0x36000053, // tbz w19, #0, skip
        0x8b0b018c, // add x12, x12, x11
        0xf1000673, // skip: subs x19, x19, #1
        0x54ffff21, // b.ne outer
        0x14000000, // b .
    ];
    for shared in [true, false] {
        SHARED.set(Some(shared));
        CFG.set(Some((1, 1, true)));
        for el in [0,1] {
            compare_near_unmapped_page_with(el,&prog,&[0x100,0x101,0xff0], |_| {});
        }
        CFG.set(None);
        SHARED.set(None);
    }
}

