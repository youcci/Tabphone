from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('sprint/state.rs').read_text().replace('(((pc >> 2) as u32 ^ (pc >> 16) as u32 ^ ctx) & (JC_ENTRIES - 1)) as usize', '''let key = pc ^ ((ctx as u64) << 32);
        (key.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> (64-JC_ENTRIES.trailing_zeros())) as usize''')
(src/'state.rs').write_text(s)
s=Path('sprint/translate.rs').read_text()
i=s.index('    f.local_get(pc)',s.index('fn jump_slot('))
s=s[:i]+'''    f.local_get(pc).local_get(state).i32_load(off::CTX).op(op::I64_EXTEND_I32_U);
    f.i64_const(32).op(op::I64_SHL).op(op::I64_XOR);
    f.i64_const(0x9E37_79B9_7F4A_7C15_u64 as i64).op(op::I64_MUL);
    f.i64_const((64-area::JC_ENTRIES.trailing_zeros()) as i64).op(op::I64_SHR_U).op(op::I32_WRAP_I64);'''+s[s.index('\n}',i):]
(src/'translate.rs').write_text(s)
