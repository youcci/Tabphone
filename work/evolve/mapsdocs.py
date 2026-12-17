from pathlib import Path
for p in [Path('README.md'),Path('vgpu/performance.md')]:
    s=p.read_text()
    s=s.replace('It depth-tests the fragments and resolves a 4× multisampled color target.', 'It depth-tests the fragments, resolves a 4× multisampled color target and checks that a Boolean visibility query writes 1 into guest memory.')
    s=s.replace('None of these tests establishes visual parity with an iPhone.', '''A third test submits VectorKit’s Clear, Grid and ImageCopy pairs, including both settings of the Grid vertex constant. It checks the clear and copied pixels, visibility reset and accumulation, and neighboring bytes in the result buffer. Both Grid cases cover pipeline compilation and submission only. None of these tests establishes visual parity with an iPhone.''')
    s=s.replace('A longer run also exposed a MapKit snapshot service failure when allocating a cube texture. The new guest test covers the requested shape. It does not verify that service or the Maps app.', '''After adding cube textures, a longer boot reached a 486 × 486 MapKit surface. The next requests involved VectorKit and a visibility buffer. The browser test above covers those operations with controlled inputs. It does not verify the Maps app.''')
    s=s.replace('node app/check-siri.mjs /path/to/inputs/data.img','node app/check-siri.mjs /path/to/inputs/data.img\nnode app/check-maps.mjs /path/to/inputs/data.img')
    s=s.replace('It cannot observe overlapping primitives within that draw.','''It cannot observe overlapping primitives within that draw.
7. `app/metal-maps.mjs` binds VectorKit attributes and copies only the specialized buffer ranges. `app/metal-visibility.mjs` issues a WebGPU occlusion query per draw and reduces the results to 64-bit Boolean values at the offsets requested by the guest. The reduction supports reset and accumulation across render passes. Sample counting remains unsupported.''')
    p.write_text(s)
