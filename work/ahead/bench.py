from pathlib import Path
import json
s="""A separate Chromium test checked the arithmetic on synthetic, contiguous spans of 65,536 pixels. It ran the original instructions on the single-core ARM64 JIT and compared every output byte with the isolated Wasm SIMD implementation. Each timing is the median of seven samples after three warmups. Each sample ran 64 passes. The SIMD time includes resetting the first input for each pass. The tests omit page checks, row transfer and dispatch overhead in the live bridge. These figures describe arithmetic throughput only.

| Per 65,536 pixels | ARM64 JIT | Wasm SIMD |
| --- | ---: | ---: |
"""
for name,title in [('modulate','Color modulation'),('mix','Masked blending')]:
 data=json.loads(Path('ahead/bulk-'+name+'.log').read_text())
 assert len(data['sets'][0])==len(data['sets'][1])==7
 a,b=data['medians']
 s+=f'| {title} | {a*1000:.1f} µs | {b*1000:.1f} µs |\n'
Path('ahead/bench.md').write_text(s+'\n')
