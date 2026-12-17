from pathlib import Path
for name in ['README.md','vgpu/performance.md']:
 p=Path(name)
 s=p.read_text()
 a=s.index('The display service then aborted')
 b=s.index('The page stops this failed boot.',a)
 s=s[:a]+"""The browser compiled the display service's first `fixed_vert_lph_spc` and `fixed_frag_lph_cph` pipeline using 5 vertex and 60 fragment function constants supplied by iOS. The next required pipeline exceeded the device's support and `backboardd` aborted. """+s[b:]
 s=s.replace('and the Metal shared-event counter.', 'and the Metal shared-event counter. The last draw uses indexed triangles and premultiplied source-over blending.')
 s=s.replace('It does not implement arbitrary shaders, compute encoders, multiple color targets, general blending, waits on future queue signals or cross-process Metal event export.', 'It does not implement arbitrary shaders, compute encoders, writes to multiple color targets, dual-source blending, waits on future queue signals or cross-process Metal event export.')
 s=s.replace('The Rust Wasm compiler checks the supported ABI', 'The Rust Wasm compiler parses the typed function constants, specializes the shader, checks the supported ABI')
 p.write_text(s)
