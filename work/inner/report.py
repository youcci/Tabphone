from results import *
from tables import experiments
s=Path('inner/base/README.md').read_text()
a=results('inner')
b=results('stacklink')
probe=results('smooth')
m=med(a)
passed,gap=stats(a)
intro=f"""**Performance.** In six round trips from a saved Home Screen, reopening Clock took a median {m[0][0]:.3f} seconds and swiping Home took {m[1][0]:.3f} seconds. The median time to the first visible motion was {m[0][3]/1000:.2f} seconds on opening and {m[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. See the [repeated comparison](#repeated-comparison-on-the-settled-checkpoint) for the first reopen after each restore and the four later reopens.

"""
s=s[:s.index('**Performance.**')]+intro+s[s.index('## Start'):]
s=s.replace('Compiled code now jumps directly to later blocks in the same region and loops back directly for single-block loops.','''The ARM64 JIT emits direct forward branches and a local Wasm loop for a block that jumps back to its own start, even inside a larger region. When both outcomes of a conditional branch stay in the region and the next instruction is the next block, they share one instruction-count update. Every block still checks the instruction limit on entry. Other backward branches use the dispatch table.

''').replace('\n Instruction lookup uses','\nInstruction lookup uses')
s=s.replace('50 native JIT tests','51 native JIT tests').replace('second_way_observes\n','second_way_observes nested_branches\n')
s=s.replace('The ARM64 check uses the single-core browser engine.', 'The ARM64 check uses the single-core browser engine. It stops a counted loop inside a multi-block region at seven consecutive instructions and checks each register and PC against its expected value.')
after=s[s.index('On the busier checkpoint a separate diagnostic recorded'):]
s=s[:s.index('| 1.1 |')]
for i,r in enumerate(a):
 s+=f'| {i//3+1}.{i%3+1} | {cells(r)} |\n'
g0,g1=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',Path('stretch/inner-gate.log').read_text()).groups())
gpu=Path('stretch/inner-coverage.log').read_text()
def get(k):
 return int(re.search(k+": '([0-9]+)'",gpu).group(1))
assert all(get(x)>0 for x in 'resamples blends expansions masks tints halfSpans matrices packs'.split()) and get("mergeTables")==1
c,h=re.findall(r'frame candidate after ([0-9.]+) s',gpu)
pixels,reused=map(int,re.search(r'\[corners\] (\d+) Wasm pixels, (\d+) reused',gpu).groups())
merged=int(re.search(r'\[merge\] (\d+) WebGPU table pixels, 0 Wasm',gpu).group(1))
late=sum(f[3]>=250 for row in a for f in row)
endpoint=sum(row[i][0]>=[2,1][i]for row in a for i in [0,1])
s+=f"""| Median | {cells(m)} |

{passed} of the twelve animations met both frame requirements using unrounded measurements. The longest interval between distinct frames was {gap:.2f} ms. The final guest swap arrived a median {m[0][4]/1000:.2f} seconds after the last opening layer draw and {m[1][4]/1000:.2f} seconds after the last closing draw. {late} actions missed the first-motion deadline and {endpoint} missed the matching-surface deadline.

The previous ten-second and 15 FPS requirement passed in a separate three-cycle test with median times of {g0:.3f} seconds for Clock and {g1:.3f} seconds for Home. The captures come from the last cycle, four seconds after a matching Clock image and three seconds after a matching Home image. Clock still shows clipped controls at the bottom. Recognizing an image cannot establish that all controls are drawn or the app is ready for further input.

On the busier Interactive checkpoint the launcher test exercised the eight direct GPU pixel operations on {get("processedPixels"):,} pixels, including {get("matrices"):,} RenderBox matrices, {get("tints"):,} QuartzCore tints and {get("halfSpans"):,} half-float spans. The ninth compute pipeline generated the merge table once. The last worker sample reported {merged:,} pixels using that table and {pixels:,} translated corner pixels including {reused:,} reused results. Clock took {c} seconds and Home took {h} seconds. The largest interval between changed frames in this test was {max(map(float,re.findall('maxGapMs: ([0-9.]+)',gpu))):.2f} ms.

### Repeated comparison on the settled checkpoint

Two fresh Chromium sessions per build each ran three round trips with identical input files. The first two builds ran in alternating order. The final loop changes were tested afterward. The table shows medians in seconds for six actions per direction, then the two first actions after restore and the four later ones separately.

| Build | Clock | Home | First Clock | First Home | Later Clock | Later Home | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
"""
for label,rows in [('Four-register JIT baseline',b),('Two-way probes and merge table',probe),('With local loops',a)]:
 s+=f'| {label} | '+ ' | '.join(f'{v[0]:.3f}'for fn in [med,first,later] for v in fn(rows))+f' | {stats(rows)[0]} of 12 |\n'
full=''.join(log('inner-'+suffix)for suffix in ['first','repeat'])
def pair(key):
 values=list(map(float,re.findall(key+r': ([0-9.]+)',full)))
 assert len(values)==12
 return [median(values[i::2])for i in [0,1]]
phases=list(zip(*map(pair,['inputToGeometryMs','geometryToMotionMs','inputToSwapMs','swapToVisibleMs'])))
s+=f"""
The median time to first motion changed from {med(b)[0][3]:.0f} to {m[0][3]:.0f} ms on opening and {med(b)[1][3]:.0f} to {m[1][3]:.0f} ms on closing. The original build's longest gap was {stats(b)[1]:.2f} ms. The intermediate build's longest gap was {stats(probe)[1]:.2f} ms. The amount of guest work varies by run. Two sessions per build cannot establish a consistent improvement.

| Stage, median ms | Input to guest geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
"""
for k,vs in zip(['Clock','Home'],phases):s+='| '+k+' | '+' | '.join(f'{v:.2f}' for v in vs)+' |\n'
s+="""
Most of the delay to first movement preceded the first matching guest geometry. Reducing the work performed by SpringBoard before presentation is a higher priority than texture uploads.

"""
bench=Path('inner/bench.log').read_text()
def looping(tag):
 d=list(map(float,re.findall(tag+r'\.html nested loops median [0-9,]+ inner iterations ([0-9.]+) ms',bench)))
 assert len(d)==3
 return median(d)
s+=f"""### Nested loops in generated Wasm

The single-core Chromium test executes 2,097,152 inner iterations in groups of 256. The median fell from {looping('smooth'):.2f} ms to {looping('inner'):.2f} ms over three interleaved runs per build. Each run takes seven timed samples after three warmups. The test stops at every instruction around the inner loop exit and checks three registers and the program counter. An independent native test compares a nested loop with a faulting load and forward skip against the interpreter at both privilege levels, with and without a shared function table.

"""
after=after.replace('On the busier checkpoint a separate diagnostic recorded', 'On the busier checkpoint a separate diagnostic before the loop changes recorded')
after=after.replace('### Distance-field tests',experiments()+'### Distance-field tests')
after=after.replace('### Conflicting page translations','### Conflicting page translations before the loop changes')
after=after.replace('A separate Chromium test passed every one of','A second local test compared 747 complete rows of 8 to 256 samples against the ARM64 interpreter, including page crossings. The final CPU state and all 16 KiB of test memory matched for every row. Twelve unsupported cases left state and memory unchanged. This harness used synthetic memory mappings with the code signature assumed valid. A separate Chromium test passed every one of')
Path('inner/report.md').write_text(s+after)
