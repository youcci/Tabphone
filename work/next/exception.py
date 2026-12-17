from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'translate.rs'
s=p.read_text()
Path('next/translate.orig').write_text(s)
s=s.replace('        SysReg::EsrEl1 if el1 => MrsSrc::State(off::ESR_EL1),','''        SysReg::VbarEl1 if el1 => MrsSrc::State(area::VBAR_EL1),
        SysReg::EsrEl1 if el1 => MrsSrc::State(off::ESR_EL1),''').replace('        SysReg::SpsrEl1 if el1 => off::SPSR_EL1,','''        SysReg::SpsrEl1 if el1 => off::SPSR_EL1,
        SysReg::VbarEl1 if el1 => area::VBAR_EL1,
        SysReg::FarEl1 if el1 => off::FAR_EL1,
        SysReg::EsrEl1 if el1 => off::ESR_EL1,''').replace('''                } else if reg == SysReg::Fpsr {''','''                } else if reg == SysReg::VbarEl1 {
                    // Same alignment mask as the interpreter's sysreg_write.
                    self.f.local_get(L_STATE);
                    self.get_x(rt);
                    self.f.i64_const(!0x1f).op(op::I64_AND).i64_store(o);
                } else if reg == SysReg::Fpsr {''')
p.write_text(s)
p=src/'state.rs'
s=p.read_text().replace('ESR_EL1 and FAR_EL1 (MRS only)','ESR_EL1 and FAR_EL1 (MRS/MSR at EL1)').replace('    /// Total bytes of the area: the software TLB tables, the clock of several\n    /// cores, the chain and exit counters.\n    pub const SIZE: u32 = EXITS + 8 * 8;', '''    /// Keep the system-only exception vector outside the 1024-byte user
    /// register file. Exceptions and interrupts are delivered after leave.
    pub const VBAR_EL1: u32 = EXITS + 8 * 8;
    pub const SIZE: u32 = VBAR_EL1 + 16;''')
s=s.replace('        cpu.sys.spsr_el1 = self.spsr_el1;', '''        cpu.sys.spsr_el1 = self.spsr_el1;
        cpu.sys.far_el1 = self.far_el1;
        cpu.sys.esr_el1 = self.esr_el1;''')
s=s.replace('ctx: u32, limit: u64) {\n        #[cfg(target_endian', '''ctx: u32, limit: u64) {
        write_u64(mem, at, area::VBAR_EL1, cpu.sys.vbar_el1);
        #[cfg(target_endian''')
s=s.replace('at: usize, cpu: &mut Cpu) {\n        #[cfg(target_endian','''at: usize, cpu: &mut Cpu) {
        cpu.sys.vbar_el1 = read_u64(mem, at, area::VBAR_EL1);
        #[cfg(target_endian''')
s=s.replace('let mut mem = vec![0x55; at + off::SIZE];','let mut mem = vec![0x55; at + area::SIZE as usize];').replace('            back.x[20] = 0;', '''            back.x[20] = 0;
            back.sys.vbar_el1 = 0x1000;
            back.sys.far_el1 = 1;
            back.sys.esr_el1 = 2;''')
p.write_text(s)
