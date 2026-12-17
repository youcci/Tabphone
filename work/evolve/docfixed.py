from pathlib import Path
for p in [Path('README.md'),Path('vgpu/performance.md')]:
    s=p.read_text()
    s=s.replace('None of these tests establishes visual parity with an iPhone.', '''A fourth test renders six fixed-function QuartzCore variants. It checks opaque white, transparent black and a sampled color, including three specializations with unused inputs left unbound. None of these tests establishes visual parity with an iPhone.''')
    s=s.replace('The separate ChronoCore service also stopped during startup.', '''The separate ChronoCore service also stopped during startup. Waking the display exposed a fixed-function specialization that the translator rejected because texture coordinates, the sampler and the LOD bias were not enabled together. The translator now checks which inputs the specialized shader reads. The six cases above use controlled inputs.''')
    s=s.replace('node app/check-maps.mjs /path/to/inputs/data.img','node app/check-maps.mjs /path/to/inputs/data.img\nnode app/check-fixed.mjs /path/to/inputs/data.img')
    p.write_text(s)
