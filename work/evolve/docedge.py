from pathlib import Path
for p in [Path('README.md'),Path('vgpu/performance.md')]:
    s=p.read_text()
    s=s.replace('A fourth test renders six fixed-function QuartzCore variants. It checks opaque white, transparent black and a sampled color, including three specializations with unused inputs left unbound.', '''A fourth test renders seven fixed-function QuartzCore variants. It checks opaque white, transparent black and a sampled color, including three specializations with unused inputs left unbound. The seventh uses the function constants that the display service sent at wake. A synthetic shape must produce a transparent corner, an opaque center and a partially covered edge.''')
    s=s.replace('The six cases above use controlled inputs.', '''The wake shader also reads a vector from the image arguments in fragment buffer 1. The translator now loads that range and uses the original shader’s coverage calculation with a WebGPU screen-space derivative. The test verifies the exact specialization with controlled vertices and uniforms.''')
    p.write_text(s)
