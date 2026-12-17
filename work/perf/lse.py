from pathlib import Path
import shutil
def edit(path,patches):
 f=Path('Vetro/crates/vetro-'+path)
 backup=Path('perf/'+f.name)
 if not backup.exists():shutil.copyfile(f,backup)
 s=backup.read_text()
 for a,b in patches:
  assert a in s,a
  s=s.replace(a,b,1)
 f.write_text(s)
edit('cpu/src/decode.rs',[
 ('pub enum Insn {','''pub enum Insn {
    /// Scalar FEAT_LSE. The interpreter also handles the paired encodings.
    Lse { word: u32 },'''),
 ('fn ldst(w: u32) -> Insn {','''fn ldst(w: u32) -> Insn {
    let cas = w & 0x3fa0_7c00 == 0x08a0_7c00;
    let rmw = w & 0x3f20_0c00 == 0x3820_0000 && (w >> 12 & 15) <= 8;
    if cas || rmw {
        return Insn::Lse { word: w };
    }''')])
edit('cpu/src/exec.rs',[('Insn::Undefined => self.lse','Insn::Lse { word } => self.lse(word, mem)?,\n            Insn::Undefined => self.lse')])
edit('jit/src/wasm.rs',[('    /// `i64.atomic.rmw.add`','''    /// i64.atomic.rmw.* on 1, 2, 4 or 8 bytes. The encoding of each
    /// operation starts at the 64-bit opcode, then skips two i32 variants.
    pub fn i64_atomic_rmw_n(&mut self, base: u8, size: u8) -> &mut Self {
        let opcode = base + if size == 3 { 0 } else { size + 3 };
        self.atomic(opcode, u32::from(size), 0)
    }
    /// `i64.atomic.rmw.add`''')])
edit('jit/src/translate.rs',[
 ('            Insn::Wfi => return Kind::Unsupported,','''            Insn::Lse { word } if s.parallel => {
                // Min/max and CASP still use the CPU's compare-and-swap loop.
                return if word & 0x3fa0_7c00 == 0x08a0_7c00 || matches!(word >> 12 & 15, 0..=3 | 8) {
                    Kind::Linear
                } else {
                    Kind::Unsupported
                };
            }
            Insn::Wfi => return Kind::Unsupported,'''),
 ('    fn insn(&mut self, insn: &Insn) {','''    // Inline scalar LSE atomics only on shared RAM. Missing, unaligned,
    // device and watched pages exit before the operation and retry in the
    // interpreter. Wasm SC covers both acquire and release variants.
    fn lse_atomic(&mut self, word: u32) {
        let el = self.sys.expect("system mode").el;
        let size = (word >> 30) as u8;
        let total = 1u32 << size;
        let rn = ((word >> 5) & 31) as u8;
        let rs = ((word >> 16) & 31) as u8;
        let rt = (word & 31) as u8;
        self.sp_check(rn);
        self.get_xsp(rn);
        self.f.local_set(t64(4));
        let write = area::tlb(el, true);
        self.tlb_hit(t64(4), total, area::tlb(el, false));
        self.tlb_hit(t64(4), total, write);
        self.f.op(op::I32_AND).op(op::I32_EQZ).if_(BLOCK_EMPTY);
        self.exit_fault();
        self.f.end();
        self.f.local_get(t32(2)).i64_load(write + 8).local_get(t64(4)).op(op::I64_ADD).op(op::I32_WRAP_I64);
        self.get_x(rs);
        if word & 0x3fa0_7c00 == 0x08a0_7c00 {
            self.get_x(rt);
            self.f.i64_atomic_cmpxchg_n(total, 0);
            self.set_x(rs);
        } else {
            let code = match word >> 12 & 15 {
                0 => 0x1f, // LDADD
                1 => {
                    self.f.i64_const(-1).op(op::I64_XOR);
                    0x2d // LDCLR
                }
                2 => 0x3b, // LDEOR
                3 => 0x34, // LDSET
                8 => 0x42, // SWP
                _ => unreachable!(),
            };
            self.f.i64_atomic_rmw_n(code, size);
            self.set_x(rt);
        }
    }

    fn insn(&mut self, insn: &Insn) {'''),
 ('        let pc = self.pc;\n        match *insn {\n            Insn::AddSubImm', '        let pc = self.pc;\n        match *insn {\n            Insn::Lse { word } => self.lse_atomic(word),\n            Insn::AddSubImm')])
