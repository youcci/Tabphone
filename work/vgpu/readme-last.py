from pathlib import Path
for name in ['README.md','vgpu/performance.md']:
 p=Path(name)
 s=p.read_text().replace('commits six command buffers','commits seven command buffers')
 s=s.replace('The last draw uses indexed triangles and premultiplied source-over blending.',"""The last glass draw uses indexed triangles and premultiplied source-over blending. The seventh command buffer combines `std_vert1_lph` with `luma_boost_lph`. It draws overlapping triangles that each add luminance to the previous pixel. The guest read back the expected BGRA word `ff4e4e8e`.""")
 s=s.replace("The browser compiled the display service's first `fixed_vert_lph_spc` and `fixed_frag_lph_cph` pipeline using 5 vertex and 60 fragment function constants supplied by iOS. The next required pipeline exceeded the device's support and `backboardd` aborted. The page stops this failed boot.", """The browser compiled the display service's solid and textured `fixed_vert_lph_spc` and `fixed_frag_lph_cph` variants using 5 vertex and 60 fragment function constants supplied by iOS. It also compiled the luminance adjustment. The panel connected, but the first frame was black. Live rendering still encounters unsupported commands. A connection alone does not establish a working Home Screen.""")
 s=s.replace('System boot with this experimental device stops at an unsupported compositor pipeline.', 'System boot with this experimental device can reach a connected but blank panel.')
 s=s.replace('a 64 MiB retained resource budget per client and a 16 MiB buffer limit','a 192 MiB retained resource budget per client and a 32 MiB buffer limit')
 s=s.replace('The device serializes submissions.',"""A luminance pass reads the previous pixel from color attachment zero. For this single-sample case the browser ends the pass before each triangle, copies the previous attachment into a read-only texture and continues with load enabled. This preserves order for overlapping triangles but adds a full attachment copy per primitive. The implementation limits such draws to 32 triangles in a pass. It can clear or preserve additional attachments with inactive write masks.

The device serializes submissions.""")
 p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace('Diagnostic boot only. The tested compositor stops at an unsupported pipeline. Saving is disabled.','Diagnostic boot only. The display may stay black when Metal commands are unsupported. Saving is disabled.')
p.write_text(s)
p=Path('app/index.html')
s=p.read_text().replace('On the tested iOS build a required compositor pipeline fails and startup stops.', 'The display can stay blank or startup can stop if the compositor needs unsupported commands.')
p.write_text(s)
p=Path('app/check-guest-metal.mjs')
s=p.read_text().replace("'Metal: QuartzCore glass verified']", "'std_vert1_lph + luma_boost_lph','Metal: framebuffer fetch verified','Metal: QuartzCore glass verified']").replace('length>=6','length>=7')
p.write_text(s)
