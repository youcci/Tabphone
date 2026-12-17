from results import *
import json
s=Path('smooth/notes.md').read_text()
a=results('smooth')
b=results('stacklink')
m=med(a)
passed,gap=stats(a)
assert all(f[3]>=250 for row in a for f in row) and all(row[0][0]>=2 and row[1][0]>=1 for row in a)
intro=f"""**Performance.** In six round trips from a saved Home Screen, reopening Clock took a median {m[0][0]:.3f} seconds and swiping Home took {m[1][0]:.3f} seconds. The median time to the first visible motion was {m[0][3]/1000:.2f} seconds on opening and {m[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. See the [repeated comparison](#repeated-comparison-on-the-settled-checkpoint) for the first reopen after each restore and the four later reopens.

"""
s=s[:s.index('**Performance.**')]+intro+s[s.index('## Start'):]
after=s[s.index('### Earlier ARM64 register passing'):]
s=s[:s.index('| 1.1 |')]
for i,r in enumerate(a):
 s+=f'| {i//3+1}.{i%3+1} | {cells(r)} |\n'
g0,g1=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',Path('stretch/smooth-gate.log').read_text()).groups())
gpu=Path('stretch/smooth-coverage.log').read_text()
def get(k):
 return int(re.search(k+": '([0-9]+)'",gpu).group(1))
assert all(get(x)>0 for x in 'resamples blends expansions masks tints halfSpans matrices packs'.split()) and get("mergeTables")==1
c,h=re.findall(r'frame candidate after ([0-9.]+) s',gpu)
pixels,reused=map(int,re.search(r'\[corners\] (\d+) Wasm pixels, (\d+) reused',gpu).groups())
merged=int(re.search(r'\[merge\] (\d+) WebGPU table pixels, 0 Wasm',gpu).group(1))
s+=f"""| Median | {cells(m)} |

{passed} of the twelve animations met both frame requirements using unrounded measurements. The longest interval between distinct frames was {gap:.2f} ms. The final guest swap arrived a median {m[0][4]/1000:.2f} seconds after the last opening layer draw and {m[1][4]/1000:.2f} seconds after the last closing draw. All twelve actions missed the first-motion and matching-surface deadlines.

The previous ten-second and 15 FPS requirement passed in a separate three-cycle test with median times of {g0:.3f} seconds for Clock and {g1:.3f} seconds for Home. The captures come from the last cycle, four seconds after a matching Clock image and three seconds after a matching Home image. Clock still shows clipped controls at the bottom. Recognizing an image cannot establish that all controls are drawn or the app is ready for further input.

On the busier Interactive checkpoint the launcher test exercised the eight direct GPU pixel operations on {get("processedPixels"):,} pixels, including {get("matrices"):,} RenderBox matrices, {get("tints"):,} QuartzCore tints and {get("halfSpans"):,} half-float spans. The ninth compute pipeline generated the merge table once. The last worker sample reported {merged:,} pixels using that table and {pixels:,} translated corner pixels including {reused:,} reused results. Clock took {c} seconds and Home took {h} seconds. The largest interval between changed frames in this test was {max(map(float,re.findall('maxGapMs: ([0-9.]+)',gpu))):.2f} ms.

### Repeated comparison on the settled checkpoint

Two fresh Chromium sessions per build each ran three round trips with identical input files. Each pair ran the previous four-register JIT build first. The table shows medians in seconds for the six round trips, then the two first round trips after restore and the four later ones separately.

| Sample | Prior Clock | Current Clock | Prior Home | Current Home |
| --- | ---: | ---: | ---: | ---: |
"""
for label,fn in [('All',med),('First after restore',first),('Subsequent',later)]:
 x,y=fn(b),fn(a)
 s+=f'| {label} | {x[0][0]:.3f} | {y[0][0]:.3f} | {x[1][0]:.3f} | {y[1][0]:.3f} |\n'
full=''.join(log('smooth-'+suffix)for suffix in ['first','repeat'])
def pair(key):
 values=list(map(float,re.findall(key+r': ([0-9.]+)',full)))
 assert len(values)==12
 return [median(values[i::2])for i in [0,1]]
phases=list(zip(*map(pair,['inputToGeometryMs','geometryToMotionMs','inputToSwapMs','swapToVisibleMs'])))
s+=f"""
The median time to first motion changed from {med(b)[0][3]:.0f} to {m[0][3]:.0f} ms on opening and {med(b)[1][3]:.0f} to {m[1][3]:.0f} ms on closing. The prior build met both frame requirements during {stats(b)[0]} of twelve animations. Its longest gap was {stats(b)[1]:.2f} ms. Home was about {100*(1-m[1][0]/med(b)[1][0]):.1f}% faster in this sample. Overall Clock times were effectively unchanged. The number of guest instructions varies by run. Two sessions per build cannot establish a consistent improvement.

| Stage, median ms | Input to guest geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
"""
for k,vs in zip(['Clock','Home'],phases):s+='| '+k+' | '+' | '.join(f'{v:.2f}' for v in vs)+' |\n'
s+="""
Most of the delay to first movement preceded the first matching guest geometry. At the measured rates, reaching the 250 ms deadline requires reducing that wait by over four times on closing and over six times on opening. Earlier geometry and reducing the work performed by SpringBoard before presentation are higher priorities than texture uploads.

### Distance-field tests

A local test ran the original 83 ARM64 instructions on 524,288 synthetic pairs of distance and normal samples in the interpreter. The Wasm calculation matched every output pixel and cumulative floating-point flag, including 2,048 division overflows. The Rust test checks a digest of those outputs. A separate Chromium test passed every one of the 65,536 table entries through the production worker and WebGPU queue. All four 32-bit words in every entry matched the reference.

In a Chromium test with 65,536 synthetic pixels the ARM64 JIT took 44.7 ms and the Wasm calculation with a populated table took 2.2 ms. All output bytes matched on every pass. The medians exclude three warmups and include seven timed runs alternating order. This measures the arithmetic alone. It excludes guest mapping checks, table initialization, row transfers and the last guest iteration. A separate GPU test took 1.75 ms to submit and read back the table once.

### Conflicting page translations

A separate three-cycle instrumented run counted scalar user-mode reads before the first matching window geometry. Of 32.21 million probes during opening, 9.84 million missed the first slot and 9.61 million found the displaced translation in the second. On closing, 7.89 million of 28.63 million missed the first slot and 7.69 million hit the second. These are medians over all four cores. The new JIT can use those second hits directly in generated Wasm.

The single-core kernel benchmark follows two linked nodes in ordinary RAM 262,144 times. Nodes either map to separate slots or compete for the same slot. The table gives medians in milliseconds across three interleaved runs per build after three warmups and seven timed samples each. Separate tests check both privilege levels, top-byte tags, shared memory, acquire and release ordering, unaligned addresses and cross-page faults against the interpreter.

| Transfers | Prior separate | Current separate | Prior conflicting | Current conflicting |
| --- | ---: | ---: | ---: | ---: |
| Scalar | 0.6 | 0.6 | 1.7 | 1.1 |
| Pair | 0.5 | 0.5 | 2.6 | 1.4 |
| 128-bit vector | 0.7 | 0.6 | 2.7 | 0.7 |

"""
Path('smooth/report.md').write_text(s+after)
