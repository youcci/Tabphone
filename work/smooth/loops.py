from pathlib import Path
src=Path('smooth/smooth/translate.rs').read_text()
a=src.index('    let multi = r.bbs.len() > 1')
b=src.index('    let mut body',a)
src=src[:a]+'''    let loops_to_self = |bb: &Bb| {
        bb.insns.last().and_then(|i| {
            let at = bb.pc.wrapping_add(4 * (bb.insns.len() as u64 - 1));
            direct_target(i, at, r.sys)
        }) == Some(bb.pc)
    };
    let multi = r.bbs.len() > 1 || loops_to_self(&r.bbs[0]);
'''+src[b:]
src=src.replace('        loop_depth: 0,','        loop_depth: 0,\n        inner_loop: None,').replace('    loop_depth: u32,','    loop_depth: u32,\n    /// A local loop starts after the block entry label, before its budget check.\n    inner_loop: Option<u32>,')
src=src.replace('        t.cur = i;','''        // Enter through the region table once, including when execution
        // resumes here. The local back edge still visits the budget check.
        if n > 1 && loops_to_self(bb) {
            t.f.loop_(BLOCK_EMPTY);
            t.inner_loop = Some(t.f.depth);
        }
        t.cur = i;''').replace('        t.bb(bb, multi);','''        t.bb(bb, multi);
        if t.inner_loop.take().is_some() {
            t.f.end();
        }''')
a=src.index('        let rel = f.depth - self.loop_depth;')
b=src.index('    // --- registers',a)
src=src[:a]+'''        let label = self.branch_label(j);
        self.f.br(label);
    }

    /// Enclosing Wasm label for an in-region target. Only general back
    /// edges go through the region table. A self edge has its own loop.
    fn branch_label(&mut self, j: usize) -> u32 {
        let f = &mut self.f;
        let n = self.bb_index.len();
        if j > self.cur {
            return f.depth - self.loop_depth - (n - j) as u32;
        }
        self.block_regs.backedge(j);
        if j == self.cur {
            return f.depth - self.inner_loop.unwrap_or(self.loop_depth);
        }
        f.i32_const(j as i32).local_set(L_NEXT);
        f.depth - self.loop_depth
    }

'''+src[b:]
k='''        self.f.if_(BLOCK_EMPTY);
        self.jump(target, done, false);
        self.f.end();
        self.jump(next, done, true);'''
assert src.count(k)==1
src=src.replace(k,'''        // A taken local branch and its fallthrough retire the same
        // instructions. Keep the condition on the stack and update the
        // counter just once. The existing labels accept an empty stack.
        if let (Some(&taken), Some(&fall)) = (self.bb_index.get(&target), self.bb_index.get(&next))
            && fall == self.cur + 1
        {
            self.f.local_get(L_STEPS).i64_const(done as i64).op(op::I64_ADD).local_set(L_STEPS);
            let label = self.branch_label(taken);
            self.f.br_if(label);
            return;
        }
'''+k)
src=src.replace('Only back edges and external entries go through','Only non-local back edges and external entries go through')
Path('smooth/lab/Vetro/crates/vetro-jit/src/translate.rs').write_text(src)
