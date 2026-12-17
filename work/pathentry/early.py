exec(open('chron/stats.py').read().split('code=Path')[0])
p=base/'Vetro/crates/vetro-jit/src/translate.rs'
s=p.read_text()
a='        let labels: Vec<u32> = (0..n as u32).collect();'
assert s.count(a)==1
p.write_text(s.replace(a,'''        // A chain usually arrives on the same basic block that originally
        // made the region hot. Retain the full table for secondary entries,
        // loop backs and resumption after a budget or helper exit.
        if n >= 4 && r.sys.is_some() {
            let main = r.entry_index();
            t.f.local_get(L_NEXT);
            if main == 0 {
                t.f.op(op::I32_EQZ);
            } else {
                t.f.i32_const(main as i32).op(op::I32_EQ);
            }
            t.f.br_if(main);
        }
'''+a))
