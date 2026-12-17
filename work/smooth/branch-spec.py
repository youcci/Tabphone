from pathlib import Path
src=Path('Vetro/docs/specs/jit.md').read_text()
a=src.index('In a loop: it looks up `pc`')
b=src.index('otherwise it writes the entry',a)
src=src[:a]+'''The dispatcher checks both ways of the jump cache
(`area::JC`). It computes the low 64 bits of
`(pc ^ (u64(ctx) << 32)) * 0x9E3779B97F4A7C15` and uses the top
`log2(JC_ENTRIES)` bits of that result as the first slot. The other
slot differs in the low index bit. If neither full pair of tags matches
`pc` and `ctx`, it calls `env.resolve` (1 if the host wrote the entry,
0 to return with `NEXT`). If `steps + maximum steps of the entry > limit`
it returns with `NEXT`. '''+src[b:].replace('otherwise it writes the entry','Otherwise it writes the entry',1)
src=src.replace('''labels. External entries and backward jumps in multi-block regions use
the dispatch table. A single-block loop branches to itself directly.
Block budget checks remain in place on all paths.''','''labels. A branch to its own block goes straight to the local Wasm loop,
even in a multi-block region. Other backward branches and external entries
use the region table. When a conditional branch and the next sequential
instruction both stay in the region, one instruction count update serves
both paths and `br_if` selects the destination. Every path still enters
through the destination's budget check.''')
Path('smooth/lab/Vetro/docs/specs/jit.md').write_text(src)
