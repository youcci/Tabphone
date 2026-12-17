from pathlib import Path
from statistics import median
import re
def parse(name):
 s=Path('stretch', name+'.log').read_text()
 nums=lambda pat:[float(v) for v in re.findall(pat+r'([0-9.]+)',s)]
 rows=[]
 for kind in ['clock','home']:
  i=0 if kind=='clock' else 1
  seconds=nums(kind+' frame candidate after ')
  fps=nums('  fps: ')[i::2]
  gap=nums('  maxGapMs: ')[i::2]
  first=nums('first visible layer change in ms ')[i::2]
  tail=nums('  tailMs: ')[i::2]
  assert len(seconds)==len(fps)==len(gap)==len(first)==len(tail)==3
  rows.append(list(zip(seconds,fps,gap,first,tail)))
 return list(zip(*rows))
a=parse('guard')
b=parse('guard-release-strict')
runs=a+b
def cells(row):
 l,r=row
 return f'{l[0]:.3f} s | {r[0]:.3f} s | {l[3]:.0f} ms | {r[3]:.0f} ms | {l[1]:.2f} | {r[1]:.2f} | {l[2]:.1f} ms | {r[2]:.1f} ms'
m=[[median(x[direction][i] for x in runs) for i in range(5)] for direction in [0,1]]
s='''The stricter test still fails. On this Mac two fresh Chromium sessions ran three Clock round trips each. Both used the same four-worker Wasm engine, hardware WebGPU, a 640 × 1384 display and a saved Home Screen with Clock suspended. Run A also logged guest metrics and motion samples. Run B used the release HTML and the standard measurement script. They measure app reopening from a checkpoint. Other apps and first launches may take longer.

Only a matching guest image ends each action. Response means the first visible motion of the matching layer. The gaps are the longest intervals between changed animation frames. The rates exclude waiting for the first layer and the subsequent guest swap.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for k,series in [('A',a),('B',b)]:
 for j,row in enumerate(series):s+=f'| {k}{j+1} | {cells(row)} |\n'
s+=f'| Median | {cells(m)} |\n'
passing=sum(1 for row in runs for x in row if x[1]>=60 and x[2]<=25)
s+=f'''
Run A passed all six animation checks. Run B missed at least one refresh. Across both runs, {passing} of 12 animations passed both the 60 FPS and 25 ms checks before rounding. After the last opening layer draw, Clock still took a median {m[0][4]/1000:.2f} seconds to appear. High frame rates during motion do not establish that the app accepts input at that rate.

A separate profiling run covered the first 2.6 seconds after the tap. Of the sampled non-idle time, only about 0.1% was in the previously identified QuartzCore rendering address range. The rest included ordinary guest code, kernel work, dispatch and translation. This sample covers a subset of graphics routines. It suggests investigating the path from input through SpringBoard and backboardd before the first animation transaction.

In single-core Chromium loop tests against the previous release, median time for the two-million-instruction copy loop went from 2.20 to 1.60 ms. For 65,536 iterations the FP32 estimate went from 2.30 to 1.20 ms and the repeated-lane FP16 refinement from 5.40 to 4.60 ms. These are isolated loop tests.

Validation passed for 416 Rust library and system tests, 42 native JIT tests and 28 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. The display checks exercised WebGPU and software fallback. The pixel comparisons covered 1,048,295 source-over pixels, all 65,536 pairs of 8-bit interpolation weights and 63,488 finite half conversions. The interaction test saw only the one loopback page request and the original guest files kept their timestamps.
'''
print(s.splitlines()[12:15])
Path('march/table.md').write_text(s)
