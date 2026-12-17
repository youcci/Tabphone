from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
orig=Path('milestone/base')
s=(orig/'translate.rs').read_text()
def repl(a,b):
 global s
 assert s.count(a)==1,(a,s.count(a))
 s=s.replace(a,b)
repl('''/// Local variables: 0 = pointer to `JitState`, 1..=31 x0..x30, 32 SP,
/// 33 NZCV (i32), then temporaries.
const L_STATE: u32 = 0;
const L_NZCV: u32 = 33;
const L_T64: u32 = 34;''','''/// Shared system regions take the instruction count, entry and common
/// argument registers as Wasm parameters. Other regions use the same local
/// numbering and get their values from JitState.
const L_STATE: u32 = 0;
const L_X: u32 = 3;
const CARRIED: u32 = 2;
const L_NZCV: u32 = L_X + 32;
const L_T64: u32 = L_NZCV + 1;
fn region_type(m: &mut Module, carry: bool) -> u32 {
    use ValType::*;
    if carry {
        let mut args = vec![I32, I64, I32];
        args.extend([I64; CARRIED as usize]);
        m.ty(&args, &[I32])
    } else {
        m.ty(&[I32], &[I32])
    }
}''')
repl('const L_STEPS: u32 = L_T64 + 10;', 'const L_STEPS: u32 = 1;')
repl('const L_NEXT: u32 = L_T32 + 5;', 'const L_NEXT: u32 = 2;')
s=s.replace('.local_get(1 + r)', '.local_get(L_X + r)').replace('.local_get(1 + r as u32)', '.local_get(L_X + r as u32)').replace('.local_set(1 + r)', '.local_set(L_X + r)').replace('.local_set(1 + r as u32)', '.local_set(L_X + r as u32)')
repl('let t_blk = m.ty(&[I32], &[I32]);','let carry = chaining == Some(Chaining::SharedArgs);\n    let t_blk = region_type(&mut m, carry);')
repl('let shared = chaining == Some(Chaining::Shared);','let shared = carry || chaining == Some(Chaining::Shared);')
repl('ty: t_blk, count: names, shared','ty: t_blk, count: names, shared, carry')
repl('    shared: bool,\n}', '    shared: bool,\n    carry: bool,\n}')
repl('    Shared,\n}', '''    Shared,
    /// Shared system table with register arguments. All entries use the
    /// same signature as the corresponding system dispatcher.
    SharedArgs,
}''')
repl('pub fn dispatcher_with(memory: MemoryImport, count: bool) -> Vec<u8> {','''pub fn dispatcher_with(memory: MemoryImport, count: bool) -> Vec<u8> {
    system_dispatcher(memory, count, false)
}

pub(crate) fn system_dispatcher(memory: MemoryImport, count: bool, carry: bool) -> Vec<u8> {''')
repl('    let resolve = m.import_func("env", "resolve", t);','    let resolve = m.import_func("env", "resolve", t);\n    let callee = region_type(&mut m,carry);')
repl('    f.local_get(s).local_get(w).i32_const(26).op(op::I32_SHR_U).i32_store(off::ENTRY);','    if !carry { f.local_get(s).local_get(w).i32_const(26).op(op::I32_SHR_U).i32_store(off::ENTRY); }')
repl('''    f.local_get(s).local_get(w).i32_const(8).op(op::I32_SHR_U);
    f.i32_const((TABLE_SIZE - 1) as i32).op(op::I32_AND).call_indirect(t);''','''    f.local_get(s);
    if carry {
        f.local_get(s).i64_load(off::STEPS);
        f.local_get(w).i32_const(26).op(op::I32_SHR_U);
        for r in 0..CARRIED {f.local_get(s).i64_load(off::X + 8*r);}
    }
    f.local_get(w).i32_const(8).op(op::I32_SHR_U);
    f.i32_const((TABLE_SIZE - 1) as i32).op(op::I32_AND).call_indirect(callee);''')
repl('    let all = t.written;\n    t.flush();','''    let carry = chain.is_some_and(|c| c.carry);
    let args = if carry { CARRIED } else { 0 };
    let all = t.written;
    // Carried registers can have changed in an earlier region even when
    // this region does not mention them. Spill on every exit from a chain.
    t.written &= !((1u64 << args)-1);
    t.flush();''')
repl('    // NEXT (the common case) without calls; the others with `rt.finish`.','''    f.local_get(L_STEPS).local_get(L_EXIT_DONE).op(op::I64_ADD).local_set(L_STEPS);
    if let Some(c) = chain.filter(|c| c.carry) {
        f.local_get(L_EXIT_CODE).op(op::I32_EQZ).if_(BLOCK_EMPTY);
        chain_tail(f,c);
        f.end();
        for r in 0..args {
            f.local_get(L_STATE).local_get(L_X+r).i64_store(off::X+8*r);
        }
    }
    // A hit above needs no round trip through the register file. On a
    // miss the dispatcher and host still see an ordinary architectural state.''')
repl('    f.local_get(L_STEPS).local_get(L_EXIT_DONE).op(op::I64_ADD).call(finish);','    f.local_get(L_STEPS).call(finish);')
repl('''    f.local_get(L_STEPS).local_get(L_EXIT_DONE).op(op::I64_ADD).local_set(L_STEPS);
    f.local_get(L_STATE).local_get(L_STEPS).i64_store(off::STEPS);
    if let Some(c) = chain {''','''    f.local_get(L_STATE).local_get(L_STEPS).i64_store(off::STEPS);
    if let Some(c) = chain.filter(|c| !c.carry) {''')
repl('    pro.local_get(L_STATE).i64_load(off::STEPS).local_set(L_STEPS);','    if !carry {pro.local_get(L_STATE).i64_load(off::STEPS).local_set(L_STEPS);}')
repl('        if n > 1 {\n            pro.local_get(L_STATE)', '        if n > 1 && !carry {\n            pro.local_get(L_STATE)')
repl('    for r in 0..=B_SP {\n        if load', '    for r in args..=B_SP {\n        if load')
repl('''    pro.locals = vec![
        (32, ValType::I64),''','''    if !carry {pro.locals.extend([(1,ValType::I64),(1,ValType::I32)]);}
    pro.locals.extend([
        (32-args, ValType::I64),''')
repl('        (N_V128, ValType::V128),\n    ];','        (N_V128, ValType::V128),\n    ]);')
repl('    f.local_get(L_STATE).local_get(w).i32_const(26).op(op::I32_SHR_U).i32_store(off::ENTRY);','    if !c.carry {f.local_get(L_STATE).local_get(w).i32_const(26).op(op::I32_SHR_U).i32_store(off::ENTRY);}')
repl('''        count(f);
        f.local_get(L_STATE).local_get(w).i32_const(8).op(op::I32_SHR_U);''','''        count(f);
        f.local_get(L_STATE);
        if c.carry {
            f.local_get(L_STEPS).local_get(w).i32_const(26).op(op::I32_SHR_U);
            for r in 0..CARRIED {f.local_get(L_X+r);}
        }
        f.local_get(w).i32_const(8).op(op::I32_SHR_U);''')
(src/'translate.rs').write_text(s)
s=(orig/'sys.rs').read_text()
repl('let c = if shared { Chaining::Shared }','let c = if shared { Chaining::SharedArgs }')
repl('let wasm = translate::dispatcher_with(self.cfg.memory, self.cfg.names);','let wasm = translate::system_dispatcher(self.cfg.memory, self.cfg.names, self.engine.shared_table());')
(src/'sys.rs').write_text(s)
