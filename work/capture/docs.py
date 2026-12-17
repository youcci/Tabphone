from pathlib import Path
src=Path('capture/prev')
notes=Path('capture/notes.md').read_text()
notes+="""
In a four-core Chromium test at 1170 × 2532, the settled Control Center over Home used 10,199 grid cells, including 1,039 from the current draw. The overlay over Clock used 10,130 cells from the verified pull-down. The Home test also saw newly drawn panels deliver 8,105 samples in a single direct swap before shape checks. The number varies as iOS redraws portions of the display.

A separate Clock round trip took 11.34 seconds to reopen Clock and 15.14 seconds to return Home. The median time from worker post to GPU completion was 3.91 ms over 178 direct swaps. These measurements cover one run, including other local test activity. They do not measure the cost of backdrop capture in isolation. Interaction still takes seconds.
"""
detail="""
#### Implementation and verification

The software material substitutions in the prepared guest occur during view setup. The capture uses the remaining QuartzCore drawing operations on build 24B156. The implementation in `Vetro/crates/vetro-machine/src/blend.rs` observes an already validated vImage source-over call. It samples the background operand before dispatch, including on a tile cache hit. `backdrop.rs` caps the number of observations per swap at 131,072. Overflow discards the batch. The operation still runs normally. Only the browser display changes.

`panel.rs` compares the preflighted destination addresses with the physical pages actually read for the BGRA8 display swap. It drops unrelated or ambiguous pages, padding, overwritten fills and unsupported formats. The optional grid follows the original image payload, with bit 8 set on the swap command. Each 8 × 8 cell carries a sampled RGB color and a material tag. The WebGPU display receives no guest addresses. The switch disables new observations. No samples are saved in a checkpoint.

`app/materials.mjs` verifies rounded geometry and system colors. Additional floating capsules away from the standard bottom bars need matching captured coverage. This is a heuristic and can miss or misclassify controls. `app/backdrop.mjs` checks the current mask and nearby screen samples before reusing a reduced color field on partial redraws. A pull from the top right can also keep a dimmed grid in memory for up to 30 seconds. Matching requires the visible dimming to agree across the scene. Matched cells can continue during the same overlay. The browser clears its working field on a detected scene break, power-off, visibility loss, disabling glass or closing the session.

`app/glass.mjs` uploads the reduced field as a WebGPU texture. A normalized separable blur combines captured samples with exposed pixels and excludes controls and text. Refraction and edge lighting run inside the verified shapes before layer animation. The screen canvas exposes the shape count in `data-glass`, the total usable grid cells in `data-backdrop` and the subset newly captured in the current direct swap in `data-captured`. A zero total with active shapes means that frame uses the nearby-color estimate.
"""
s=(src/'README.md').read_text()
s=s[:s.index('**Liquid Glass** appears')]+notes+detail+'\n'+s[s.index('### Display tests'):]
s=s.replace('The current release passed 433 Rust library and system tests, two native checkpoint hint tests, 55 native JIT tests and 40 JavaScript tests including the large disk overlay.', 'The backdrop build passed 432 Rust library tests and 45 JavaScript tests including the large disk overlay. Earlier checks also covered the system probe, two native checkpoint hint tests and 55 native JIT tests.')
s=s.replace('to check the switch.','to check the switch. Add BACKDROP=1 to pull down Control Center, verify active backdrop cells, then check device loss. This test assumes an unlocked iPhone Home Screen and a hardware WebGPU adapter.')
Path('README.md').write_text(s)
s=(src/'Tabphone-performance.md').read_text()
s=s[:s.index('**Liquid Glass** appears')]+notes+'\n'+s[s.index('## Display sizing'):]
s=s.replace('[Control Center](Tabphone-ControlCenter.png)','[Control Center over Home](Tabphone-ControlCenter.png) · [Control Center over Clock](Tabphone-ControlCenter-Clock.png)')
Path('capture/performance.md').write_text(s)
