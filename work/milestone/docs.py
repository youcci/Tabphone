from pathlib import Path
src=Path('milestone/baseline/README.md').read_text()
s=src.replace('### ARM64 and input performance\n\n',Path('milestone/sections.md').read_text()+'### ARM64 and input performance\n\n'+Path('milestone/cpu.md').read_text())
s=s.replace('### Browser graphics comparison\n',Path('milestone/evaluation.md').read_text()+'### Earlier browser graphics comparison\n')
s=s.replace('Set `WEBGPU=1`', '''Set `LAYERS=1` in the direct WebGPU test to hash 100 × 216 canvas samples and report distinct images, average rate and longest gap from first to last GPU completion separately for opening and closing. The test checks for at least 15 FPS in both directions. Readbacks add work. A missed layer match or long pause can fail this optional performance test.

Set `WEBGPU=1`''')
s=s.replace('Changes include large-disk offsets','Changes include Core Animation presentation, kernel translation caches, Wasm register passing, large-disk offsets')
Path('README.md').write_text(s)
s=s.replace('Eleven entry points pass through the interpreter, including six QuartzCore sampling routines, three vImage operations and two display boundaries.', 'Fifteen instruction boundaries pass through the interpreter, including six QuartzCore sampling routines, three vImage operations, two display boundaries and four Core Animation observers.')
s=s.replace('and uniform scale. These calls','and uniform scale, together with the available velocity samples. These calls')
s=s.replace('within one address space and one display interval. It sends normalized geometry to the page.', 'within one address space. The matcher can carry a set of bindings updated within 350 ms across one swap boundary. Another swap without fresh motion or a second of inactivity expires those bindings. The worker sends normalized geometry and velocities to the page.')
s=s.replace('The WebGPU pass moves the outgoing surface while waiting for the next iOS frame.', 'The WebGPU pass moves the outgoing surface while waiting for the next iOS frame. It interpolates between observed samples using a cubic curve and limits slopes so the result stays within those samples.')
s=s.replace('Set `LAYERS=1`', 'Set `MILESTONE=1` alongside `DIRECT=1 WEBGPU=1` to check both interaction times against 10 seconds and run the layer frame-rate checks. The command reports all missed targets. It is expected to fail on the tested Mac while timing is above the target.\n\nSet `LAYERS=1`')
Path('README.md').write_text(s)
