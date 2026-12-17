from pathlib import Path
src=Path('active/base')
s=(src/'jit.md').read_text()
s=s.replace('next one as they are.', '''next one as they are.

Top-level unconditional writes before any read or possible exit can omit
the incoming register load. This includes exits on memory faults and stops
after writes to watched code. If a region writes flags but does not read
incoming flags, it can also omit those five field loads. When the flag
write is conditional, the function uses a private FK local initialized to
-1 to skip the spill on paths that leave NZCV untouched. That value is
never stored into JitState.''')
s=s.replace('''A TLBI by VA removes only the
jump cache and software TLB entries within the 1 GiB around the address
(`Tlb::invalidations_since`).''','''With 4 KiB granules, a TLBI by VA invalidates
jump targets in the corresponding 1 GiB range. The data index stores the
mapping size at fill, including when a displaced entry moves to the second
way. A lookup checks buckets for a 4 KiB page, a 2 MiB block and a 1 GiB
block. Tag bits above VA[55] are ignored for invalidation. All cached
slices of the affected mapping are invalidated across ASIDs. Unknown
sizes use the conservative 1 GiB range. The usual full flush covers an
overrun of the invalidation log or a change of translation regime.''')
s=s.replace('counts in 16 bytes each. A parallel core', '''counts in 16 bytes each. A matching visit below promotion can return Cold
after draining dirty code without binding RAM or synchronizing the JIT
address context. No compiled code or JIT translation can be used until
the full synchronization path runs. A parallel core''')
Path('Vetro/docs/specs/jit.md').write_text(s)
s=(src/'README.md').read_text()
s=s.replace("It fills exposed regions with diffuse colors sampled from the edges. Some windows can be cropped incorrectly. Incoming app pixels and the actual wallpaper behind a window require a guest swap.",'''When the guest has already exposed some background around the app, WebGPU moves that area separately using the observed background scale. A second pass filters the two edges of the current swap once into a 2 × 640 half-float texture. It fills the area obscured by the app from those colors. The compositor discards that texture on cancellation or a new swap. Cropping and the edge of the mask can still be approximate. Incoming app pixels and obscured wallpaper require a guest swap.''')
s=s.replace('The JIT handles invalidations within a single address range without allocating a list.', '''With 4 KiB granules, the JIT records the original mapping size when it fills either way of its data cache. Invalidating a page removes all cached slices of any block mapping it overlaps. Other pages can stay resident. Jump targets still use a conservative 1 GiB range. The single-page case needs no list allocation.''')
a=s.index('New checkpoints can carry')
s=s[:a]+'''Before entering compiled code, a core checks an atomic flag for writes to executable pages. It takes the queue lock only when there is work. A branch still below the compilation threshold can return directly to the interpreter on an exact cache hit. The JIT refreshes the memory mapping before it can run any translated region. In the generated Wasm, a register that is unconditionally overwritten before any read or possible exit can skip its initial load. Paths that leave the condition flags unchanged preserve the old flags, including on early exits.

QuartzCore uses reciprocal square root estimates when drawing masks. The emulator precomputes the 384 possible significand estimates with the same integer algorithm as the ARM64 interpreter. The SIMD helper reads just the input vector and stages the destination before updating the cumulative floating-point flags.

'''+s[a:]
s=s.replace('The ARM64 check runs two loops in the single-core browser engine.', '''The ARM64 check uses the single-core browser engine. It includes cold and translated integer flag operations, inverse square root estimates and a pair of kernel tests that invalidate the current page or its neighbor.''')
Path('README.md').write_text(s)
