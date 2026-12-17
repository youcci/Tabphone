/// Byte loads feed separate halfword loads on the same page. A late
/// byte fault must keep the preceding arithmetic, and a table fault
/// must leave the byte index in its destination.
#[test]
fn indexed_halfwords_keep_partial_registers_on_fault() {
    let mut prog=[
        0x9274cc22, // and x2,x1,#-4096
        0x39400026,0x78667846, // ldrb w6,[x1], ldrh w6,[x2,x6,lsl #1]
        0x0b0620c6, // add w6,w6,w6,lsl #8
        0x39400427,0x78677847, // byte 1 followed by table[w7]
        0x0b0700c6,0x0b0620c6,
        0x39400827,0x78677847, // byte 2
        0x0b0700c6,0x0b0620c6,
        0x39400c27,0x78677847, // byte 3
        0x8b060129,0xcb070129, // x9 += x6 - x7
        0xd1000673, // sub x19,x19,#1
        0xb5fffdf3, // cbnz x19,#-68
        0x14000000, // b .
    ];
    CFG.set(Some((1,1,true)));
    for el in [0,1] {
        for seed in [2,3] {
            prog[0]=0x9274cc22;
            compare_page_cases(el,&prog,&[0x100,0x101,0xffd,0xffe,0xfff],Some(seed),|_|{});
            prog[0]=0xaa0103e2; // mov x2,x1 (input and table overlap)
            compare_page_cases(el,&prog,&[0x100,0x101,0xfff],Some(seed),|_|{});
        }
    }
    CFG.set(None);
}
