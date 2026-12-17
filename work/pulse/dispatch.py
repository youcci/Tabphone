from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('pulse/index.rs').read_text()
s=s.replace('    /// Maximum steps of the jump cache entry of `pc`, if it is valid for `ctx`.\n','')
s=s.replace('fn probe_jc(&self, mem: &[u8], pc: u64, ctx: u32) -> Option<u8>', 'fn probe_jc(&self, mem: &[u8], pc: u64, ctx: u32) -> Option<u32>').replace('hit.then(|| state::read_u32(mem, e, 12) as u8)','hit.then(|| state::read_u32(mem, e, 12))')
s=s.replace('self.cache.install_jc(mem, pc, ctx, w, shift);','''self.cache.install_jc(mem, pc, ctx, w, shift);
                state::write_u32(mem, at, off::ENTRY, w);''')
i=s.index('            if missed.is_none() && self.dispatcher.is_some()')
j=s.index('            let look = match missed',i)
s=s[:i]+'''            let (ctx, w) = if missed.is_none() && self.dispatcher.is_some()
                && let Some(w) = self.cache.probe_jc(self.engine.memory(), pc, ctx) {
                    if (w & 0xff) as u64 > budget - done {
                        break Next::One;
                    }
                    self.cache.stats.jc_probes += 1;
                    self.cache.stats.regime_probes += after_switch as u64;
                    (ctx, w)
            } else {
'''+s[j:]
s=s.replace('self.cache.install_jc(m, pc, ctx, w, shift);','''self.cache.install_jc(m, pc, ctx, w, shift);
                (ctx, w)
            };
            let m = self.engine.memory();''')
s=s.replace('            match self.dispatch(cpu, mmu, phys, &regs, el, fl, time, done, &mut pc) {','''            // The shared dispatcher can consume the word we just verified.
            // Private tables still perform their own lookup and write the entry.
            state::write_u32(m, at, off::ENTRY, w);
            match self.dispatch(cpu, mmu, phys, &regs, el, fl, time, done, &mut pc) {''')
for key,num in [('a','0x103'),('b','0x207'),('miss','0x309')]:
 s=s.replace('c.probe_jc(&m, pc, '+key+'), Some('+num[-1]+')','c.probe_jc(&m, pc, '+key+'), Some('+num+')')
s=s.replace('Some(id as u8)', 'Some(0x100 + id)').replace('for &pc in &pcs {\n            assert_eq!(c.probe_jc(&mem, pc, 7), Some(3),','for (k,&pc) in pcs.iter().enumerate() {\n            assert_eq!(c.probe_jc(&mem, pc, 7), Some((k as u32 + 1) << 8 | 3),')
(src/'sys.rs').write_text(s)
s=Path('pulse/orig/translate.rs').read_text()
i=s.index('    f.local_get(s).i64_load(off::PC).local_set(pc);',s.index('pub(crate) fn system_dispatcher'))
j=s.index('    f.local_get(s).i64_load(off::STEPS);',i)
s=s[:i]+'''    if carry {
        // SysJit and env.resolve both supply the fully checked word.
        // Shared regions receive the entry as an argument, leaving this
        // field free for the handoff. Always recheck the asynchronous limit.
        f.local_get(s).i32_load(off::ENTRY).local_set(w);
    } else {
'''+s[i:j]+'''    }
'''+s[j:]
s=s.replace('    // steps + maximum steps of the block > limit: to the host\n    f.local_get(e).i32_load(area::JC + 12).local_set(w);','    f.local_get(e).i32_load(area::JC + 12).local_set(w);')
s=s.replace('    // A region that returns `CHAIN` already checked','    if !carry {\n    // A region that returns `CHAIN` already checked').replace('    f.loop_(BLOCK_EMPTY);\n    if count {\n        f.local_get(s)','    f.loop_(BLOCK_EMPTY);\n    }\n    if count {\n        f.local_get(s)')
i=s.index('    f.local_tee(code).op(op::I32_EQZ).br_if(1);',i)
j=s.index('    f.end();\n    f.op(op::UNREACHABLE);',i)
s=s[:i]+'''    if carry {
        // Shared tail calls already checked both ways. NEXT means either
        // a budget stop (word cleared) or a genuine miss. Resolve only the
        // latter, after the region has spilled its carried registers.
        f.local_tee(code).if_(BLOCK_EMPTY).local_get(code).op(op::RETURN).end();
        f.local_get(s).i32_load(off::ENTRY).op(op::I32_EQZ);
        f.if_(BLOCK_EMPTY).i32_const(NEXT as i32).op(op::RETURN).end();
        f.local_get(s).call(resolve).br_if(0);
        f.i32_const(NEXT as i32).op(op::RETURN);
    } else {
'''+s[i:j]+'''    }
'''+s[j:]
a='''    f.local_get(L_STATE).i64_load(off::LIMIT).op(op::I64_GT_U).br_if(0);
    if !c.carry {'''
assert s.count(a)==1
s=s.replace(a,'''    f.local_get(L_STATE).i64_load(off::LIMIT).op(op::I64_GT_U);
    if c.carry {
        // Zero cannot be a valid word (a block has at least one step).
        f.if_(BLOCK_EMPTY).local_get(L_STATE).i32_const(0).i32_store(off::ENTRY).br(1).end();
    } else {
        f.br_if(0);''')
(src/'translate.rs').write_text(s)
s=Path('pulse/orig/state.rs').read_text().replace('    pub entry: u32,','''    /// Shared-argument system dispatch passes the index as a parameter
    /// and reuses this field for the checked jump word (zero on budget stop).
    pub entry: u32,''')
(src/'state.rs').write_text(s)
