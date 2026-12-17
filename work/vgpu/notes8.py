from pathlib import Path
for p in [Path('README.md'),Path('vgpu/performance.md')]:
 s=p.read_text()
 s=s.replace('System boot with this experimental device can reach a connected but blank panel.', 'A cold system boot reached the Apple logo. The Home Screen still requires the ordinary display path.')
 a=s.index("The program calls `MTLCreateSystemDefaultDevice`")
 b=s.index("**System-wide Liquid Glass remains blocked.**",a)
 s=s[:a]+'''An iOS process calls `MTLCreateSystemDefaultDevice`, creates a queue on `RgfxMetalDevice` and commits eight command buffers. The shaders come from the selected iOS disk. The test supplies small textures and constants. It checks these results inside iOS.

- A copy, fill and BGR5A1 texture round trip preserve all 4,096 expected bytes.
- QuartzCore's `variable_blur_vert_lpf` runs with `glass_background_r_lpf`, `glass_background_minimal_lpf`, `glass_background_cr_lpf` and `glass_background_c_lpf`. The first draw uses a split red and blue texture and a circular distance field. Four more draws return distinct green pixels through a locked BGRA IOSurface. The last uses indexed triangles and premultiplied source-over blending. The guest exports and imports a shared event, commits a buffer before signalling it and checks the updated values through both handles.
- `std_vert1_lph` and `luma_boost_lph` draw overlapping triangles. The guest changes offsets mid-pass and reads back the expected cumulative BGRA word `ff4e4e8e`.
- The eighth buffer uploads a fresh image, dispatches the MPSImage compute function `D8F18H` over 64 × 32 pixels and copies the result to a shared buffer. The red and blue samples read back as `ff1622df` and `ffe67216`. These checks cover selected inputs. They do not measure pixel parity with an iPhone.

'''+s[b:]
 s=s.replace('The panel connected, but the first frame was black. Live rendering still encounters unsupported commands. A connection alone does not establish a working Home Screen.', 'WebGPU completed 25- and 24-operation command buffers for the system compositor. The Apple logo appeared at full resolution. The system also requested unsupported programs including `siriChipVert` and `compositeSphere`. We have not reached Home or verified app interaction with this device enabled.')
 s=s.replace('The screenshots and timings below use that earlier display path.', 'The Home Screen and app screenshots and timings use the ordinary display path.')
 s=s.replace('A shared event is published after WebGPU finishes and the written bytes reach the guest.', 'When a queue waits for a future event, the relay can continue servicing other queues and display swaps. Shared event ports let clients import a common timeline. Completion notifications follow the WebGPU submission and guest readback.')
 s=s.replace('A luminance pass reads the previous pixel', '''5. `app/metal-compute.mjs` binds the MPSImage kernel's source, sampler, destination and 128-byte parameter block. The compiler checks that the only thread index is the global pixel coordinate. The dispatch preserves the guest grid on 8 × 8 WebGPU workgroups. The WebGPU pipeline is cached per writable texture format.

A luminance pass reads the previous pixel''').replace('for glass controls.\n\n5.', 'for glass controls.\n5.')
 s=s.replace('It does not implement arbitrary shaders, compute encoders, writes to multiple color targets, dual-source blending, waits on future queue signals or cross-process Metal event export.', 'Compute support covers one image kernel. BGR5A1 supports transfers only. General Metal shaders, 3D textures, multisampling, depth attachments, multiple writable color targets, dual-source blending and a blocking wait after a signal in the same submission remain unsupported.')
 s=s.replace('BOOT=1 waits for launchd,', '''For a system compositor test, set `METAL_BOOT=1 OBSERVE=48` when running `app/check-guest-metal.mjs` with the one-shot launcher URL and the three input files. Each observation allows five seconds. The check requires a fresh system pipeline and a completed shared write after launchd. Use `CAPTURE=/path/to/frame.png` to inspect the displayed image. Add `LONG_BOOT=1` to keep observing through the full interval even after the first frame.

BOOT=1 waits for launchd,''')
 if p.name=='performance.md':
  s=s.replace("## Virtual Metal device\n", "## Virtual Metal device\n\n[Guest readback test](Tabphone-Metal-test.png) · [Experimental boot](Tabphone-Metal-boot.png)\n")
 p.write_text(s)
