from pathlib import Path
src=Path('pathopt/start/jit.md').read_text()
s=src.replace('the copy in `JitState` stays valid.', '''the carried parameters are authoritative until the chain ends. The other
registers are up to date in `JitState` on entry to each region.

In a multi-block region the translator records integer register reads
and writes as it emits Wasm. When only one block uses a register, it
can load the register at the first read in that block and write the
result there. A path that skips the block never touches its slot.
Carried registers and all registers touched between a backward branch
and its target retain the original local allocation. Reads or writes
inside conditional code cannot establish that a local will be valid
after the condition. This includes both paths of an inline memory
access. Consecutive unconditional writes can omit the intermediate
store if there is no intervening exit. Every possible exit, including
an access fault or a write watch, closes that optimization window.''')
s=s.replace('next one as they are.', '''next one as they are. At translation time the region collects the set
of flag fields that any of its paths may change. A logical test needs
the result and kind. Arithmetic also needs the operands. Only a direct
write or conversion to packed flags needs the `nzcv` field stored.
If the current block already defined the flags, reading them does not
by itself require an incoming flag load.''')
assert s!=src
Path('Vetro/docs/specs/jit.md').write_text(s)
