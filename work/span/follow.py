exec(open('chron/stats.py').read().split('code=Path')[0])
p=base/'Vetro/crates/vetro-jit/src/translate.rs'
s=p.read_text()
a='''                Kind::Branch => {
                    if let Some(t) = direct_target(&insn, a, sys) {'''
assert s.count(a)==1
p.write_text(s.replace(a,'''                Kind::Branch => {
                    if sys.is_some_and(|s|s.el==0) && matches!(insn, Insn::B{link:true,..}|Insn::BranchReg{op:BrOp::Blr,..}) {
                        follow(a.wrapping_add(4));
                    }
                    if let Some(t) = direct_target(&insn, a, sys) {'''))
