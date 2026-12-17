from pathlib import Path
src=Path('hinge/sys_parity.rs').read_text()
i=src.index('fn tlbi_by_va_forgets_the_whole_block() {')
j=src.index("/// A program for the software TLB",i)
s=src[i:j].replace('fn tlbi_by_va_forgets_the_whole_block() {','''fn tlbi_by_va_forgets_the_whole_block() {
    check_block_remap(false);
}

/// Replace a non-global lower block while executing in the upper half.
/// The 16-bit ASID comes from TTBR1. Both the data lookup and chained
/// branch to the changed block must see the new mapping after ASIDE1.
#[test]
fn tlbi_by_asid_forgets_remapped_code_and_data() {
    check_block_remap(true);
}

fn check_block_remap(by_asid: bool) {
    const ASID: u64 = 0x1234 << 48;
    const NG: u64 = 1 << 11;''')
s=s.replace('0xd5088736, // tlbi vae1, x22','if by_asid { 0xd5088756 } else { 0xd5088736 }, // tlbi aside1 or vae1, x22')
s=s.replace('    put(&mut ram, l1 + 8,','    let lower = |pa| block(pa) | if by_asid { NG } else { 0 };\n    put(&mut ram, l1 + 8,').replace('block(x1)','lower(x1)').replace('block(x2)','lower(x2)').replace('    s.ttbr1_el1 = l1k;','''    s.ttbr1_el1 = l1k;
    if by_asid {
        s.tcr_el1 |= 1 << 22 | 1 << 36; // A1 and AS
        s.ttbr1_el1 |= ASID;
    }''')
s=s.replace('cpu.x[22] = D >> 12;', 'cpu.x[22] = if by_asid { ASID } else { D >> 12 };')
Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs').write_text(src[:i]+s+src[j:])
