from pathlib import Path
import re
for path in ['README.md','../outputs/Tabphone-performance.md']:
 p=Path(path)
 output=p if path=='README.md' else Path('metal/performance.md')
 s=p.read_text()
 s=re.sub(r'^\*\*\[Liquid Glass\].*$', """**[Liquid Glass](#liquid-glass)** now translates four QuartzCore glass backgrounds from a compatible local iOS image to WebGPU. The software guest still supplies the rest of the display.""",s,flags=re.M)
 s=re.sub(r'^\*\*Coverage is partial\.\*\*.*$',"""**The new path translates four original QuartzCore background functions.** When glass is enabled, a browser worker reads the framework's Metal library from the attached data disk and translates compatible AIR fragment programs to WGSL in Wasm. WebGPU compiles them once per session. Hover over the Liquid Glass switch to check whether the last frame used a translated pipeline. The HTML and source archive contain no Apple shader libraries or generated shader programs.

**Coverage is partial.** Carryseed's software renderer does not submit Metal command buffers. The browser chooses a function from the detected control shape, supplies an estimated distance field and material parameters, and samples a single filtered backdrop level. The blur, lighting, tint and foreground preservation still use Tabphone's own code. Missing libraries, unsupported functions and devices without WebGPU retain the existing fallback paths. This does not reproduce the entire Apple rendering pipeline.""",s,flags=re.M)
 s=re.sub(r'^In four-core Chromium runs at 1170.*$',"""I tested the native 1170 × 2532 display in four-core Chromium. The dock, Home Screen Search, World Clock bar and selected tab used translated programs. Control Center drew 12 tiles. On the Settings page, iOS emitted glass and backdrop requests, but its floating Search control had no recognized mask and still overlapped the list. These checks cover rendering correctness. They do not measure gesture latency.

A separate WebGPU test translated the library on the same disk. It verified all four pipelines, matching BGRA and RGBA output, color changes on a split background, white levels and preservation of icon and text pixels. Clearing the Metal face color matrix changed a white sample from RGB (250, 253, 255) to (72, 75, 77). The test also checked the fallback for an invalid disk and invalid shader.""",s,flags=re.M)
 if path=='README.md':
  s=s.replace('The canvas exposes these diagnostics for local tests.',"""#### Metal translation

The independent compiler in `metal-bridge` uses the [metal2vulkan-air decoder](https://github.com/steelbrain/metal2vulkan/tree/ea3ae5c095719234b213ec521b67e16b5dffc6d5/crates/metal2vulkan-air) pinned in Cargo.lock. See `metal-bridge/NOTICE.md` and the adjacent license files. The first build needs Cargo access to that revision. The delivered page has no runtime package downloads.

1. `app/quartz-library.mjs` walks ext4 extents for `/root/System/Library/Frameworks/QuartzCore.framework/default.metallib` on the selected base disk. It reads a fixed path and rejects links, holes, malformed entries and files above 32 MiB. Only use trusted inputs. The compiler runs in an isolated worker with a 15 second time limit. Its Wasm instance has no imported memory or host functions.
2. `metal-bridge/src/lib.rs` validates the stage, argument names, types, slots and buffer sizes. It lowers a bounded acyclic subset of the specialized typed AIR graph to WGSL. It handles branches and phi joins, vector operations, comparisons, constant-buffer loads, half rounding, sampling, texture dimensions, a checked distance derivative and selected math intrinsics. No guest code or symbol names are interpolated as WGSL. Unknown operations reject that variant.
3. `app/metal.mjs` binds a filtered backdrop and analytical signed distance field. The WebGPU uniform block packs Metal buffers 1, 9 and 6 at byte offsets 0, 320 and 352. The shader adapter hoists the derivative before the ink test. A discarded sample leaves Tabphone's ordinary background in place. Half values use f32 with explicit half rounding. Sampling, color management and numeric behavior may differ from a Metal device.
4. `app/glass.mjs` selects `glass_background_r_lpf` for bars and platters, `glass_background_minimal_lpf` for Home Search, `glass_background_cr_lpf` for Control Center modules and `glass_background_c_lpf` for selections. This is Tabphone's mapping. The guest supplies no original pipeline choice or bound textures. Missing variants use another compatible background. If all fail, the WebGPU approximation stays active. Stop and device loss release the resources.

The canvas exposes these diagnostics for local tests.""")
  s=s.replace('| `data-glass` | Total recognized shapes |',"""| `data-glass` | Total recognized shapes |
| `data-metal-state` | loading, ready or fallback |
| `data-metal` | Shapes submitted with a translated fragment program in the latest redraw |
| `data-metal-variants` | Bit mask of submitted programs, 1 for r, 2 for minimal, 4 for cr and 8 for c |""")
  s=s.replace('node app/check-glass.mjs\n','node app/check-glass.mjs\n# Optional, requires a compatible local library\nnode app/check-metal.mjs /path/to/inputs/data.img\n')
  s=s.replace('The display and glass checks require','Use METAL=1 together with GLASS=1, BACKDROP=1 and MATERIALS=1 to verify translated Home Screen and Control Center draws in the restore test. The display and glass checks require')
  s=s.replace('The emulator and this integration use AGPL-3.0-only.', 'The emulator and browser integration use AGPL-3.0-only. The independent Wasm shader compiler uses GPL-3.0-or-later.')
 output.write_text(s)
