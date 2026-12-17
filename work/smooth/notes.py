from pathlib import Path
src=Path('lookup/base/README.md').read_text()
s=src.replace('Nineteen graphics boundaries','Twenty graphics boundaries').replace('a corner rasterizer, a QuartzCore color transform', 'a corner rasterizer, a distance-field merge, a QuartzCore color transform')
s=s.replace('| RenderBox color matrix |', '''| QuartzCore smooth distance-field merge | WebGPU computes a shared table for signed distances and pairs of normal components. Wasm combines the two live input fields and the guest finishes each row. |
| RenderBox color matrix |''',1)
s=s.replace('The corner rasterizer replaces', '''The merge uses a single WebGPU dispatch to cover all 65,536 signed depths and all 256 × 256 combinations of one component of the two normals. The 1 MiB table contains scaled distances, half-precision products and differences, and packed endpoint values. Four workers share this table for the lifetime of the VM. Wasm builds it locally if the GPU is unavailable. The table contains no guest pixels. The display counts the dispatch separately from image pixels. The worker log reports how many pixels actually used the table and which backend populated it. The final per-pixel interpolation still runs in Wasm.

The translation accepts in-place rows of 8 to 256 samples from the verified caller with a width parameter of 12. It checks the code, live constants, FP mode, cumulative exception flags, stack scratch bytes, and source and destination mappings including physical overlap. It stages the result before writing the row and tracks half-precision division overflow. The last sample executes in the original loop to update registers, stack bytes and condition flags. The browser never waits for a new GPU readback per row.

The corner rasterizer replaces''',1)
s=s.replace('`app/half-span.mjs` and `app/display.mjs`','`app/half-span.mjs`, `app/merge.mjs` and `app/display.mjs`')
s=s.replace('The ARM64 JIT can share a page lookup', '''The JIT probes both cached translations of a page slot inline for aligned user-space scalar, pair and 128-bit transfers. In kernel code it uses both inline probes for reads aligned to at least eight bytes, 128-bit transfers and grouped transfers. Other kernel operations retain the smaller first-way check. Neither probe changes the mapping or invalidation records. Misses, unaligned addresses and pairs crossing a page boundary retain the checked fallback.

The ARM64 JIT can share a page lookup''',1)
s=s.replace('### Passing ARM64 registers between regions','### Earlier ARM64 register passing')
s=s.replace('Across the two timed sessions the last worker samples counted 24,863,232','Across two earlier sessions the last worker samples counted 24,863,232')
s=s.replace('426 Rust library and system tests, 49 native JIT tests','427 Rust library and system tests, 50 native JIT tests')
s=s.replace('These checks use generated data only.','With another fresh URL, run `node app/check-merge.mjs "$LOOPBACK_URL"` to compare all 262,144 GPU output words with the CPU reference. These checks use generated data only.')
s=s.replace('The ARM64 check uses the single-core browser engine.', 'The ARM64 check uses the single-core browser engine. It follows linked nodes on both distinct and conflicting virtual pages, using scalar, paired and vector transfers.')
s=s.replace('cold_fetch shape::tests','cold_fetch shape::tests merge::tests').replace('conditional_registers nested_link_and_stack','conditional_registers nested_link_and_stack second_way_observes')
s=s.replace('TINT=1 HALF_SPANS=1`','TINT=1 HALF_SPANS=1 MERGES=1`').replace('Set `CORNERS=1` to check', 'Set `MERGES=1` to require distance-field merges. With `WEBGPU=1` the test also requires exactly one GPU table dispatch, reuse for live pixels and no local table fallback. Set `CORNERS=1` to check')
Path('smooth/notes.md').write_text(s)
