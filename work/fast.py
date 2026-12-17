from pathlib import Path
p=Path('Vetro/crates/vetro-cpu/src/decode.rs')
s=p.read_text()
def add(f,body):
 global s
 line='fn '+f+'(w: u32) -> Insn {\n'
 assert line in s
 s=s.replace(line,line+body)
add('branch_reg','''    // Carryseed runs arm64e with address authentication keys inactive.
    // Interpret the branch target directly without a Linux SIGILL round trip.
    if matches!(w, 0xd65f0bff | 0xd65f0fff) {
        return Insn::BranchReg { op: BrOp::Ret, rn: 30 };
    }
    let kind = w & 0xffdf_f800;
    if kind == 0xd71f_0800 || (kind == 0xd61f_0800 && r(w, 0) == 31) {
        return Insn::BranchReg { op: if bit(w, 21) { BrOp::Blr } else { BrOp::Br }, rn: r(w, 5) };
    }
''')
add('ldst','''    // LDAPR on one CPU can use LDAR ordering. LDRAA/B with inactive keys
    // use an ordinary 64-bit load, with a split signed 10-bit displacement.
    if w & 0x3fff_fc00 == 0x38bf_c000 {
        return Insn::LoadAcquire { size: (w >> 30) as u8, rt: r(w, 0), rn: r(w, 5) };
    }
    if w & 0xff20_0400 == 0xf820_0400 {
        let offset = sext(((field(w, 22, 22) << 9) | field(w, 20, 12)) as u64, 10) * 8;
        let index = if bit(w, 11) { Index::Pre } else { Index::Offset };
        return Insn::LdSt {
            size: 3, op: MemOp::Load { signed: false, dst64: true },
            addr: AddrMode::Imm { offset, index }, rt: r(w, 0), rn: r(w, 5), unpriv: false,
        };
    }
''')
add('dp_reg','''    // PAC/AUT/XPAC are identities in this guest configuration. PACGA
    // remains undefined so the guest handles its keyed computation.
    if w & 0xffff_e000 == 0xdac1_0000
        || (w & 0xffff_e000 == 0xdac1_2000 && r(w, 5) == 31)
        || matches!(w & !31, 0xdac1_43e0 | 0xdac1_47e0)
    {
        return Insn::Nop;
    }
''')
p.write_text(s)
