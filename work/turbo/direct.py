from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'translate.rs'
s=p.read_text()
s=s.replace('''/// in memory is free; the other internal branches set `L_NEXT` and
/// return to the `loop`. Every base block checks before starting that its''','''/// in memory is free. Other forward jumps branch straight to the
/// target's label. Only back edges and external entries go through
/// the table, which a single-block loop omits entirely.
/// Every base block checks before starting that its''')
s=s.replace('''        t.loop_depth = t.f.depth;
        for _''','''        t.loop_depth = t.f.depth;
    }
    if n > 1 {
        for _''')
s=s.replace('''        if multi {
            t.f.end();''','''        if n > 1 {
            t.f.end();''')
s=s.replace('''        pro.local_get(L_STATE).i32_load(off::ENTRY).local_set(L_NEXT);''','''        if n > 1 {
            pro.local_get(L_STATE).i32_load(off::ENTRY).local_set(L_NEXT);
        }''')
s=s.replace('''        f.i32_const(j as i32).local_set(L_NEXT);
        let rel = f.depth - self.loop_depth;
        f.br(rel);''','''        let rel = f.depth - self.loop_depth;
        let n = self.bb_index.len();
        if j > self.cur {
            // Each future block still has an enclosing label. Count from
            // the loop to include any ifs around this branch.
            f.br(rel - (n - j) as u32);
        } else {
            if n > 1 {
                f.i32_const(j as i32).local_set(L_NEXT);
            }
            f.br(rel);
        }''')
p.write_text(s)
