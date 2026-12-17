from pathlib import Path
p=Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')
s=p.read_text()
i=s.index('/// The two tagged aliases compete')
s=s[:i]+'''/// The writer and reader of X9 can be skipped independently. When
/// the load faults, the exception path must see the preceding write.
/// EQ consumes the deferred zero bit before ADC reads the carry bit.
#[test]
fn sparse_blocks_preserve_registers_and_deferred_carry() {
    let prog = [
        0x1000003b, // adr x27, loop
        0x7100527f, // loop: cmp w19, #20
        0x36000073, // tbz w19, #0, test
        0xaa1303e9, // mov x9, x19
        0xf9400825, // ldr x5, [x1, #16]
        0x9a831463, // test: cinc x3, x3, eq
        0x36080053, // tbz w19, #1, carry
        0x8b0900e7, // add x7, x7, x9
        0x9a1f0108, // carry: adc x8, x8, xzr
        0xd1000673, // sub x19, x19, #1
        0xb4000053, // cbz x19, end
        0xd61f0360, // br x27
        0x14000000, // end: b .
    ];
    CFG.set(Some((1, 1, true)));
    for el in [0, 1] {
        compare_near_unmapped_page_with(el, &prog, &[0x100, 0x101, 0xfe8], |_| {});
    }
    CFG.set(None);
}

''' +s[i:]
# Only 20 trips execute the load so use a separate case for a fault
# each iteration, before the conditional skip.
s=s.replace('0x36000073, // tbz w19, #0, test\n        0xaa1303e9, // mov x9, x19\n        0xf9400825, // ldr x5, [x1, #16]','0x36000053, // tbz w19, #0, load\n        0xaa1303e9, // mov x9, x19\n        0xf9400825, // load: ldr x5, [x1, #16]').replace('0x9a831463, // test: cinc x3','0x9a831463, // cinc x3')
s=s.replace('&[0x100, 0x101, 0xfe8], |_| {});','&[0x100, 0x101, 0xff0], |_| {});')
p.write_text(s)
