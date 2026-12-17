from pathlib import Path
src=Path('README.md')
s=Path('stretch/prebridge/README.md').read_text()
s=s.replace('The WebGPU pass moves the outgoing surface while waiting for the next iOS frame. It interpolates between observed samples using a cubic curve and limits slopes so the result stays within those samples.', '''When the matching icon and mask receive the same square model, a distinct centered background in the same process can confirm the launch before presentation modifiers attach. On a return gesture, the worker looks for a pair of window planes moving together. If those same planes receive the same square destination, the renderer can start the release toward that icon. It requires fresh guest geometry for each gesture.

The WebGPU pass moves the outgoing surface while waiting for the next iOS frame. It uses a damped spring for early model or drag samples and bounded cubic interpolation for subsequent values. Position, window size, clipping, opacity, background and radius can each finish independently. A new mask value leaves the current window trajectory intact.''')
s=s.replace('The compositor discards that texture on cancellation or a new swap.', 'The compositor refreshes those colors on a new surface and discards the texture on cancellation.')
s=s.replace('Any new frame cancels interpolation immediately. A pause, display sleep, device loss or session end also cancels it. Reduced motion skips the extra presentation.', '''An unrelated swap, a pause, display sleep, device loss or session end cancels interpolation. Reduced motion skips the extra presentation.

For up to a second after a direct swap, the Wasm coordinator can skip a redundant transfer after checking the complete pixel layout and every byte of the image. An intermediate surface may also arrive while a registered window is shrinking. The renderer compares samples inside the proposed window against the previous surface before recycling its buffer. A match lets the WebGPU pass use the new texture at the current animation position on the next scheduled frame. At most two such updates can span a release, each requiring recent motion. This test is heuristic. An unexpected layout or weak match immediately shows the new image without interpolation.''')
s=s.replace('Unsupported modes and nonfinite inputs use the original interpreter.', '''Exceptional multiply and refinement lanes use the ARM reference routines. Other unsupported operations retain the interpreter path. The default-mode reciprocal square root estimate uses the same integer table for 16- and 32-bit lanes. Repeated pairs of half-precision inputs can share their result and cumulative flags within an instruction, except when the operation also reads an accumulator.

The generated Wasm handles signed and unsigned shifts of 32-bit SIMD lanes and selected half-precision moves, sign operations and conditional selects directly. The jump cache mixes the address space and higher program counter bits into its index. Full tags still determine a hit. Each core computes the address of the active software TLB bank once at binding time so translated loads and stores share the calculation.''')
s=s.replace('### Settled Home Screen and WebGPU layers','''### Current interaction tests

MEASURE_RESULTS

### Previous settled Home Screen and WebGPU layers''')
s=s.replace('On this Mac the new default checkpoint met the interaction targets','On this Mac the settled checkpoint met the earlier interaction targets')
s=s.replace('Run the timing gate on the settled checkpoint with a fresh launcher URL.', '''Run the stricter timing check on the settled checkpoint with a fresh launcher URL. It currently reports failures.

```sh
REALTIME=1 WEBGPU=1 CYCLES=3 node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

This checks all three cycles, including the first after resume. The first matching layer change must affect at least 20 sampled pixels outside the status and gesture bars and finish in under 250 ms. A darkening confined to the Clock icon is recorded separately when visible. Only a direct guest swap matching the destination can finish the two-second reopen or one-second return. The animation test requires at least 60 distinct frames per second with no gap over 25 ms between changed samples. The test samples a downscaled canvas on GPU queue completion. It cannot verify physical display scanout. Look at the reported first and last delays as well as the rate between them.

To check the previous milestone, start another fresh launcher URL.''')
if Path('stretch/results.md').exists():s=s.replace('MEASURE_RESULTS',Path('stretch/results.md').read_text().strip())
src.write_text(s)
src=Path('Vetro/docs/specs/jit.md')
s=Path('stretch/prebridge/jit.md').read_text().replace('index `(pc >> 2) & 32767`','index `((pc >> 2) ^ (pc >> 16) ^ ctx) & (JC_ENTRIES - 1)`').replace('The 32-bit offsets of the active kernel and user banks follow at 918632 and 918636.', 'The 32-bit Wasm base addresses for the active kernel and user banks follow at 918632 and 918636. Each includes the address of the core’s JIT state within the engine memory. The table displacement remains an immediate in the generated load.')
src.write_text(s)
