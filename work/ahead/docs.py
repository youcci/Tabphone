from pathlib import Path
src=Path('inner/report.py').read_text()
s=src.replace("a=results('inner')","a=results('span')").replace('stretch/inner-', 'stretch/span-').replace("log('inner-'+suffix)","log('span-'+suffix)").replace("('With local loops',a)", "('With local loops',results('inner')),('With local loops and SIMD compositing',a)").replace('The final loop changes were tested afterward.', 'The local loops and the two SIMD operations were tested in sequence afterward.')
s=s.replace('s+=f"""### Nested loops',"""s+=Path('ahead/composite.md').read_text()
s+=f\"\"\"### Nested loops""").replace("Path('inner/report.md').write_text(s+after)","")
exec(s)
s+=after
s=s.replace('Twenty graphics boundaries','Twenty-two graphics boundaries').replace('a distance-field merge, a QuartzCore color transform','a distance-field merge, two color compositing operations, a QuartzCore color transform')
s=s.replace('| RenderBox color matrix |', '''| QuartzCore color modulation and masked blend | Wasm SIMD processes four 8-bit BGRA pixels at a time, then handles any remaining channels individually. ARM64 executes the final pixel. |
| RenderBox color matrix |''')
s=s.replace('The merge uses a single WebGPU', '''The two short color operations require a supported caller and 8 to 256 pixels. Wasm translates every output and input page before committing the destination and checks for physical aliases. For modulation, each channel is multiplied by one plus the matching byte in the color. For a masked blend, the two weights are 255 minus the mask alpha and one plus that alpha. Both operations divide by 256 and truncate. The caller needs the result immediately, so the browser uses local SIMD to avoid a WebGPU readback per row. The original loop finishes the last pixel to preserve pointer increments, temporary registers and condition flags. The worker reports both pixel counts on its `[composite]` line.

The merge uses a single WebGPU''')
s=s.replace('The current release passed 427 Rust','The current release passed 428 Rust').replace('cold_fetch shape::tests merge::tests','cold_fetch shape::tests merge::tests composite::')
s=s.replace('Set `MERGES=1`', 'Set `COMPOSITE=1` to require both color modulation and masked blending in the worker counters. Set `MERGES=1`')
s=s.replace('To check the previous milestone,', '''Use `DRAG_HOME=1` with the stricter check to replace the Swipe up button with a bottom-edge pointer stroke on the display. This starts the Home timer at first contact, before the twelve moves and release. Keep the two input methods separate when comparing builds.

To check the previous milestone,''')
mod,mask=map(int,re.search(r'\[composite\] (\d+) modulated, (\d+) masked pixels',gpu).groups())
s=s.replace('The ninth compute pipeline generated the merge table once.',f'The ninth compute pipeline generated the merge table once. The two SIMD operations processed {mod:,} modulated pixels and {mask:,} masked pixels.')
s=s.replace('### Nested loops in generated Wasm','### Nested loops in generated Wasm before the SIMD changes')
s=s.replace('The sampling checks cover every finite half-precision component','The pixel tests cover packed modulation, masked blending, every finite half-precision component')
s=s.replace('Most of the delay to first movement preceded','Most of the delay to first movement preceded')
if Path('ahead/drag.md').exists():
 s=s.replace('### Repeated comparison on the settled checkpoint',Path('ahead/drag.md').read_text()+'### Repeated comparison on the settled checkpoint')
Path('ahead/report.md').write_text(s)
s=s.replace('### QuartzCore color and mask tests',Path('ahead/priority.md').read_text()+'### QuartzCore color and mask tests')
s=s.replace('The intermediate build\'s longest gap was', 'The build with two-way probes and the merge table had a longest gap of')
s=s.replace('The two short color operations require a supported caller and 8 to 256 pixels. Wasm translates every output and input page before committing the destination', 'The two short color operations require a supported caller and 8 to 256 pixels. Wasm translates every page in the accelerated part of the row before committing the destination')
s=s.replace('With local loops and SIMD compositing |','With local loops and two SIMD operations |')
s=s.replace('the following from `Vetro`.', 'the following from `Vetro`.')
if Path('ahead/bench.md').exists():
 s=s.replace('### Nested loops in generated Wasm before the SIMD changes',Path('ahead/bench.md').read_text()+'### Nested loops in generated Wasm before the SIMD changes')
Path('ahead/report.md').write_text(s)
