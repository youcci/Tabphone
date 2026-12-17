#### Implementation and verification

The six observer sites are specific to Carryseed's [24B156 software paths](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/tools/fwprep/cache.go). The browser does not run Carryseed's Android GPU host. All guest execution and rendering stay in the tab.

1. The threaded ARM64 JIT yields at the software decisions. `vetro-machine/src/material.rs` checks the instruction window and continuation, plus the backdrop result or glass witness where applicable. It sends a four-byte command over the existing per-core graphics queue. Commands are coalesced by kind until the next display swap. The queue acknowledges submission without a GPU readback. A disabled effect, an unrecognized build or a timeout leaves guest execution intact.
2. `app/material-pass.mjs` generates reusable optical profiles with refraction, reflection and edge lighting. When a suitable visible underlay exists, WebGPU reduces that texture, applies horizontal and vertical Gaussian filtering and prepares the material before the software replacement. The original guest operation still runs. The profiles are shared by material family. They do not establish the identity of a particular CALayer.
3. `blend.rs` samples both operands of a qualified QuartzCore source-over draw before dispatch. `backdrop.rs` prefers the row nearest the center of each 8 × 8 cell and discards batches above 131,072 samples. `panel.rs` verifies destination pages and the final BGRA fill on the submitted IOSurface. Ambiguous pages, padding, overwritten fills and unsupported formats are excluded. The optional grid follows the original image payload with bit 8 set on the swap command. No guest addresses cross into the display.
4. `app/materials.mjs` locates rounded controls in the resolved frame. The browser checks the screen before using a prepared app backdrop. The exposed samples must agree and every plate must have fresh matching evidence underneath. A candidate expires after six seconds or four swaps. Offscreen layers and app transitions can fail these checks. Control Center separately verifies the dimmed underlay, with a 30-second limit on the opening capture. A gesture can supply a reduced grid when only flattened panel frames are available.
5. `app/glass.mjs` skips the later blur passes on a full match. On local changes, a region mask excludes changed areas and their neighbors from the prepared blur. The shader fills those areas from current draw samples and visible pixels. The foreground mask, refraction and highlights are applied on the display before layer animation. Screen changes, visibility loss, power events, disabling glass and closing the session invalidate pending captures. No WebGPU textures or sampled color grids are serialized into checkpoints.

The canvas exposes these diagnostics for local tests.

| Attribute | Meaning |
| --- | --- |
| `data-material-requests` | Number of coalesced material events received |
| `data-material-kinds` | Observed types, with bits 1 for CoreMaterial, 2 for view glass, 4 for tab selection, 8 for module treatment and 16 for the overlay |
| `data-prepared` | Number of early background filters submitted |
| `data-early-backdrop` | 1 when the current surface uses a prepared background |
| `data-mixed-backdrop` | 1 when the early background and newer draw samples are combined |
| `data-material-shapes` | Shapes using a command-generated optical profile |
| `data-glass` | Total recognized shapes |
| `data-backdrop` and `data-captured` | Usable grid cells and the subset delivered by the current swap |
