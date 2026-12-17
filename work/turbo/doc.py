from pathlib import Path
p=Path('Vetro/docs/specs/jit.md')
s=p.read_text()
a=s.index('LDTR/STTR at EL1, checked')
b=s.index('For a parallel atomic',a)
s=s[:a]+'''LDTR/STTR at EL1 use EL0 permissions. On the first successful translation
for a user copy, the host rebinds stale user software TLB groups, sets
`utlb` and can fill the user entries for subsequent instructions within
the same dispatch. This requires little-endian EL0 and EL1. Generated
Wasm checks this binding and the full page tag for naturally aligned hits.
Runtime helpers handle misses, including both ways, unaligned accesses,
permission faults, watched pages and trapped writes.

'''+s[b:]
a=s.index('| 988 |')
b=s.index('| 992 |',a)
s=s[:a]+'''| 988 | `utlb` | u32. Set at dispatch and on the first permitted user copy when EL0 translations match the current tables and both ELs are little-endian. |
'''+s[b:]
a=s.index('The context number (ADR 0036)')
b=s.index('A TLBI by VA removes',a)
s=s[:a]+'''The system JIT assigns a separate context number to
each combination of EL, PC bit 55 and selected table base within one
epoch. This keeps high kernel code hot across low-table changes. Any
cross-half target returns from the dispatcher to the outer loop for
context selection before lookup. Data translations still track both
tables separately. Changes to SCTLR, TCR or MAIR, full invalidations
and invalidated code start new epochs. '''+s[b:]
a=s.index('The caller (`Machine::run`)')
s=s[:a]+'''Repeated interpreter-only targets use a 1024-entry cache with the
same context and generation. The interpreter still fetches and executes
the current instruction. A separate 65536-entry front stores cold visit
counts in 16 bytes each. A parallel core can reuse a fetch translation
across consecutive plain steps within a page while the MMU stamp holds.
Each step rereads the word from RAM, rechecks pending events and retains
the memory barrier. System operations and graphics bridge addresses take
the full interpreter path.

Forward branches between blocks in a region use the enclosing Wasm
labels. External entries and backward jumps in multi-block regions use
the dispatch table. A single-block loop branches to itself directly.
Block budget checks remain in place on all paths.

'''+s[a:]
s=s.replace('LDTR/STTR (at EL1 through the host with the\n  permissions of EL0)', 'LDTR/STTR (at EL1 with EL0 permissions)')
p.write_text(s)
p=Path('README.md')
s=p.read_text()
s=s.replace('It caches the last address space per privilege level, including both page table bases, and clears those hints on a new translation epoch. ', '')
a=s.index('New checkpoints can carry')
s=s[:a]+'''Compiled code now jumps directly to later blocks in the same region and loops back directly for single-block loops. Instruction lookup uses the page table selected by the program counter. Changing the lower table for a user copy can leave upper kernel jump targets valid. The generated Wasm can handle aligned ARM64 LDTR and STTR hits after the first permission check binds the user translations. Page faults, tracked writes, device access and changes of address space retain their checks.

Each core remembers more cold addresses and can skip a repeated compilation lookup for an instruction the interpreter must handle. While waiting for compilation, consecutive ordinary instructions on one page can reuse a checked fetch translation. The worker still reads every instruction from current guest RAM and checks for interrupts. The instruction budgets, virtual time settings, number of cores and WebGPU paths are unchanged.

'''+s[a:]
s=s.replace('The ARM64 check runs a small loop in the single-core browser engine and validates the exception registers.', 'The ARM64 check runs two loops in the single-core browser engine. It verifies exception registers and the exact sum of 2,560,000 copy operations with repeated TTBR0 changes.')
a=s.index('An optional Rust test compares translated exception')
b=s.index('To reproduce the interactive benchmark',a)
s=s[:a]+'''For the Rust system tests, run the following from `Vetro`. The system probe checks the interpreter and JIT against the bundled QEMU reference, with the exact ID word adjusted for Tabphone’s existing LSE extension. It also compares branch outcomes, instruction counts and exception registers.

```sh
export RUSTUP_TOOLCHAIN=nightly-2026-10-25
cargo test --locked -p vetro-isa-tests --test system_probe
cargo test --locked -p vetro-machine --lib cold_fetch
```

'''+s[b:]
s=s.replace('### Direct graphics measurements','### Earlier direct graphics measurements')
p.write_text(s)
