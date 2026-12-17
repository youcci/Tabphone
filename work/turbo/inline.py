from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'translate.rs'
s=p.read_text()
a=s.index('    /// Like [`tlb_hit`]')
s=s[:a]+'''    /// LDTR/STTR at EL1. Inline only a naturally aligned hit with a
    /// valid user-table binding. The same runtime helpers handle all
    /// other translations, watchpoints and fault/stop accounting.
    fn user_access(&mut self, bytes: u32, write: bool) {
        let tlb = area::tlb(0, write);
        if self.inline_tlb {
            self.tlb_hit(t64(4), bytes, tlb);
            self.f.local_get(L_STATE).i32_load(off::UTLB).op(op::I32_AND);
            self.f.if_(if write { BLOCK_EMPTY } else { ValType::I64 as u8 });
            self.f.local_get(t32(2)).i64_load(tlb + 8).local_get(t64(4)).op(op::I64_ADD);
            self.f.op(op::I32_WRAP_I64);
            if write {
                self.f.local_get(t64(7)).i64_store_n(bytes, 0);
            } else {
                self.f.i64_load_n(bytes, 0);
            }
            self.f.else_();
        }
        let helper = self.rt_opt(f_unpriv(write, bytes));
        self.f.local_get(L_STATE).local_get(t64(4));
        if write {
            self.f.local_get(t64(7));
        }
        self.slow_args();
        self.f.call(helper);
        if write {
            self.st_result(None);
        } else {
            self.f.if_(BLOCK_EMPTY);
            self.exit_fault_saved();
            self.f.end();
        }
        if self.inline_tlb {
            self.f.end();
        }
    }

'''+s[a:]
s=s.replace('EL0 permissions, always through the host.', 'EL0 permissions and TLB binding.')
for mode in ['true','false']:
 a=s.index(f'                            let f = self.rt_opt(f_unpriv({mode}, bytes));')
 b=s.index('                        } else',a)
 s=s[:a]+f'                            self.user_access(bytes, {mode});\n'+s[b:]
p.write_text(s)
