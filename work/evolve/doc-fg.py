from pathlib import Path
for p in [Path('README.md'),Path('vgpu/performance.md')]:
 s=p.read_text().replace('commits eleven command buffers','commits 27 command buffers')
 a=s.index("- QuartzCore's `variable_blur_vert_lpf`")
 b=s.index('- `std_vert1_lph`',a)
 s=s[:a]+'''- The first glass draw uses a split red and blue texture and a circular signed-distance field. The guest selects depth clipping and exercises both default and explicit single-view mappings. The first draw depth-tests the fragments, resolves a 4× multisampled color target and checks that a Boolean visibility query writes 1 into guest memory.
- The next 18 draws use QuartzCore’s original glass shaders. Both `variable_blur_vert_lpf` and `variable_blur_vert_lph` run with their matching `glass_background` variants (`r`, `minimal`, `cr`, `c`, `e`, `re`, `ce` and `all`) and `glass_foreground`. The two background layouts use 320 and 240 bytes. Each foreground pass uses 80 bytes and a single-level source. The guest changes the green channel for each draw and checks the result in both a locked BGRA IOSurface and a copied buffer. The foreground pixels were `ff27f214` and `ff27f614`. The test also exercises indexed draws and premultiplied source-over blending.
- The guest exports and imports a shared event. A command buffer signals through one handle and waits for a new value through the other. The guest observes the first signal, releases the wait and checks the final value.
'''+s[b:]
 for word,n in [('eighth',22),('ninth',23),('tenth',24),('eleventh',25)]:
  s=s.replace('- The '+word+' buffer ', '- Buffer '+str(n)+' ')
 s=s.replace('The guest submits a red and blue texture and reads the BGRA surface.', 'The guest draws the two halves of the output across a render barrier, changes the sampler LOD clamps and reads the BGRA surface.').replace('and `ff0000ff`.\n','''and `ff0000ff`.
- Buffers 26 and 27 exercise `alpha_threshold_lph` and `alpha_smooth_threshold_lph` using the sampler embedded in the Metal library. The guest reads back `00000000` and `ffff0000` on opposite sides of the alpha edge.
''',1)
 s=s.replace('None of these tests establishes visual parity with an iPhone.', 'Both threshold programs passed an additional 32 × 32 pixel comparison. These tests use controlled inputs and do not establish visual parity with an iPhone.')
 a=s.index('**System-wide Liquid Glass remains blocked.**')
 b=s.index('\n\n',a)
 s=s[:a]+'''**Experimental Metal has not yet reached Home.** Remove the checkpoint to make this option available under **System boot**. It starts the virtual device before launchd and disables glass reconstruction and checkpoint saving. Leave it off for the ordinary system or to resume a saved session. The Home Screen and app screenshots and timings use the ordinary display path.

During a clean boot on build 24B156 the system submitted work and opened a 1170 × 2532 IOSurface. The browser compiled the display service’s solid and textured `fixed_vert_lph_spc` and `fixed_frag_lph_cph` variants using 5 vertex and 60 fragment function constants supplied by iOS. The Apple logo appeared at full resolution. WebGPU completed 25- and 24-operation command buffers for the system compositor. SpringBoard passed a previous failure at `U16P3F3H`. We also saw five SiriUICore pairs and VectorKit work on a 486 × 486 surface. The ChronoCore service stopped separately during startup.

On wake the display service passed the earlier fixed-function specialization and translated `downsample_8_frag_lph` and `narrow_blur_19_frag_lph`. It then stopped at `alpha_threshold_lph`. That pass and the smooth variant now pass the separate guest test above. The guest test does not confirm system-wide Liquid Glass or app interaction.''' +s[b:]
 s=s.replace('The virtual device binds the submitted vertex stream, two textures, five constant-buffer ranges and render target.', 'For glass the virtual device binds the submitted vertex stream, textures, material parameters and target. The compiler verifies the counter, back edge and constant trip count for the three- and four-iteration sampling loops. It rejects other cycles.')
 p.write_text(s)
