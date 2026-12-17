from pathlib import Path
import math,sys,re,json
exec(Path('dispatch/pairs.py').read_text().split('def write_pairs')[0].replace("['pairone','pairtwo']","['baseone','basetwo']"))
from statistics import median
s=Path('cadence2/previous.md').read_text()
def paragraph(prefix,body):
 global s
 a=s.index(prefix);b=s.index('\n\n',a)
 s=s[:a]+body+s[b:]
controls=runs('relay')
rows=results('folio')
v=med(rows)
chrono=log('folio-first')+log('folio-repeat')
frames,gap=stats(rows)
assert all('TimeoutError' not in log('folio-'+name)for name in ['first','repeat','standalone'])
def details(t):
 m=re.findall(r'(?:expand|collapse) worker and GPU timing \{\s+inputToGeometryMs: ([0-9.]+),\s+geometryToMotionMs: ([0-9.]+),\s+inputToSwapMs: ([0-9.]+),\s+swapToVisibleMs: ([0-9.]+)',t)
 return [tuple(map(float,q))for q in m]
def phase_table(log):
 c=details(log)
 assert len(c)==12
 out="""| Interval | Opening Clock | Returning Home |
| --- | ---: | ---: |
"""
 for label,key in [('Input to matching guest geometry',lambda x:x[0]),('Geometry to first visible layer motion',lambda x:x[1]),('Geometry to matching surface from guest',lambda x:x[2]-x[0]),('Surface handoff through GPU completion',lambda x:x[3])]:
  out+='| '+label+' | '+' | '.join(f'{median(key(x) for x in c[j::2]):,.1f} ms'for j in range(2))+' |\n'
 return out
print(cells(v),frames,gap)
print(phase_table(chrono))
paragraph('**Performance.**',f"""**Performance.** In six round trips on the original settled checkpoint, Clock reopened in a median {v[0][0]:.3f} seconds and returning Home took {v[1][0]:.3f} seconds. The first matching motion appeared after {v[0][3]/1000:.2f} seconds on opening and {v[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. The [ARM64 comparison](#arm64-region-discovery) measures both the cost of finding code to translate and the full interaction time.""")
actions='''| Session and cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for i,row in enumerate(rows):
 actions+=f'| {i//3+1}.{i%3+1} | {cells(row)} |\n'
actions+=f'| Median | {cells(v)} |\n'
prev=s.index('Desktop Chromium ran the compact 640',s.index('### Current interaction tests'))
end=s.index('### Checkpoint training on four cores',prev)
prevdata=s[prev:end]
pointer=parse('folio-standalone')
motion=med(pointer)
stroke=median(float(x) for x in re.findall('Bottom-edge pointer stroke in ms ([0-9.]+)',log('folio-standalone')))
gate=Path('stretch/folio-gate.log').read_text()
gt,gh=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',gate).groups())
coverage=Path('stretch/folio-coverage.log').read_text()
def num(k):return int(re.search(k+": '(\\d+)'",coverage).group(1))
saved=Path('cadence2/folio-resave.log').read_text()
assert 'New checkpoint completed Clock and Home'in saved
n=int(re.search(r'hints: (\d+)',saved).group(1))
actual=f"""Desktop Chromium ran the compact 640 × 1384 display with four Wasm workers and hardware WebGPU. Two fresh browser sessions each reopened a suspended Clock app three times. Timing starts at input. A visible response needs matching window motion. Each endpoint needs a new, matching guest image. The FPS and gap columns cover distinct WebGPU canvas samples between the first and last layer draws. They exclude the waits at either end and do not measure display scanout.

{actions}
{frames} of the twelve animations met both frame requirements before rounding. The largest gap between distinct samples was {gap:.2f} ms. Timing was dominated by work before the guest posted the destination surface. The two rows that begin at geometry overlap. Each interval was calculated within an action before taking the median.

{phase_table(chrono)}
The previous ten-second and 15 FPS requirement passed in a separate three-cycle test with median times of {gt:.3f} seconds for Clock and {gh:.3f} seconds for Home. The captures come from its last cycle, four seconds after a matching Clock image and three seconds after a matching Home image. Clock still shows clipped controls at the bottom. Recognizing an image cannot establish that all controls are drawn or the app is ready for further input.

On the busier Interactive checkpoint a separate run exercised eight direct WebGPU pixel operations on {num('processedPixels'):,} pixels, including {num('matrices'):,} RenderBox matrices, {num('tints'):,} QuartzCore tints and {num('halfSpans'):,} half-float spans. Two additional WebGPU passes generated the luma and merge tables. These tests are separate from the timed round trips.

The save and restore check on the settled system completed a Clock round trip, saved a new checkpoint containing {n:,} unique JIT hints and stopped that VM. It selected the downloaded file with the same three system files, restored Home and completed another round trip with WebGPU. The checkpoint stayed private and the original files were unchanged.

### Direct gestures

A separate three-cycle session started a pointer stroke at 99.7% of the display height, then moved up in twelve steps before release. Timing began at pointer down. All three gestures returned to a live Home surface. The median stroke took {stroke:.0f} ms, the first matching return motion appeared after {motion[1][3]:.0f} ms and Home arrived after {motion[1][0]:.3f} seconds. Horizontal paging remains unverified.

"""
for name in ['relay-baseone','relay-basetwo','folio-first','folio-repeat','folio-standalone']:
 assert log(name).count('live final swap true')==6
print(table(controls),table(rows),table(controls[::3]),table(rows[::3]))
data=json.loads(re.findall('^TRACE (.*)$',Path('cadence2/walk.log').read_text(),flags=re.M)[-1])
count,old,new,reads=[x+y for x,y in zip(data[:4],data[4:])]
less=100*(1-new/old)
benchmarks=re.findall(r'1024 ARM64 pages. Median first circuit ([0-9.]+) ms, third circuit ([0-9.]+) ms, generated bytes (\d+)',Path('cadence2/regions.log').read_text())
b0,b1=benchmarks
assert b0[2]==b1[2]
comparison="""| Build and sample | Clock | Home | Opening response | Closing response | Clock instructions | Home instructions | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
"""
for name,group in [('all',lambda r:r),('first after restore',lambda r:r[::3]),('later',lambda r:r[1:3]+r[4:])]:
 for version,r in [('Previous',controls),('Current',rows)]:
  comparison+=f'| {version}, {name} | {table(group(r))} |\n'
chapter=f"""### ARM64 region discovery

When the JIT first translates a stretch of guest code, it follows branches within one 4 KiB instruction page. It used to build ordered trees of addresses, decoded instructions and branch targets. A 2 KiB index now maps each aligned instruction address directly to a decoded entry and records whether the address starts a block. Only visited instructions need decoded entries. The translator sorts the block starts, splits long blocks at the same limits and produces the same signature used to validate shared compiled code. The index lasts for one discovery, so a later lookup still has to read and validate guest memory.

A development test compared the two algorithms on 49,152 generated examples including missing words, joins, page ends, high addresses and different instruction limits. A separate diagnostic browser build recorded the reads for each discovery during two Clock round trips. It replayed each trace through both algorithms, alternating their order. The checks compared the sequence of requested addresses, whether a region was produced, its blocks, decoded instructions, words and signature.

The last periodic sample counted {count:,} discoveries and {reads:,} word requests. Across four overlapping workers the timed replays totaled {old/1e6:,.1f} ms with the old algorithm and {new/1e6:,.1f} ms with the new one, a {less:.1f}% reduction in this part of translation. These totals include clock and replay overhead. They exclude reading real guest memory, generating Wasm and compiling it in Chromium. They cannot be subtracted from elapsed app time.

A separate single-core browser test traversed 1,024 ARM64 code pages three times per fresh emulator. The first circuit includes discovery, code generation, compilation and execution. Both builds generated {int(b0[2]):,} bytes of code and produced the expected register values after each circuit.

| Median after one warm-up and five measured samples per build | First circuit | Third circuit |
| --- | ---: | ---: |
| Previous | {b0[0]} ms | {b0[1]} ms |
| Current | {b1[0]} ms | {b1[1]} ms |

#### Full interaction comparison

Four fresh sessions ran in the order previous, current, current, previous. Each used the same saved Home Screen and three round trips. The current sessions are the two reported above. The first trip after each restore is separated from the four later trips per build. Periodic worker samples estimate the total number of ARM64 instructions across the four cores in millions. Scheduling and background activity affect the amount of work each trip requires.

{comparison}
"""
comment=Path('cadence2/verdict.txt').read_text().strip()
s=s[:prev]+actual+chapter+comment+'\n\n'+s[end:]
s=s.replace('The current release passed 431 Rust library and system tests','The current release passed 433 Rust library and system tests')
s=s.replace("node app/check-arm64.mjs Tabphone.html\n", "node app/check-arm64.mjs Tabphone.html\nnode app/check-regions.mjs Tabphone.html\n")
s=s.replace("The ARM64 check uses the single-core browser engine.", """The region test uses the single-core Wasm from the supplied HTML without guest files. Each circuit runs 57,344 instructions across conditional branches and joins. The test verifies the registers, program counter, compiled execution and fault count. Pass two HTML paths to compare builds. It reverses the order each round and reports medians after discarding the first round. This test stresses compilation and does not simulate an app launch.

The ARM64 check uses the single-core browser engine.""")
s=s.replace('1. Profile time inside the translated runs that end at [uncompiled return targets](#how-much-time-the-cold-path-takes). Separate compilation, register transfer and memory translation costs. Compare those with a small decoded-instruction cache for short interpreted return paths that preserves fetch validation, invalidation, interrupts and faults. Compiling past every call already failed to improve the full interaction.', '1. Separate memory translation, helper calls and control transfers in the code that runs before SpringBoard supplies geometry. [Faster region discovery](#arm64-region-discovery) affects only the setup for those runs. Measure the effect on repeated trips as well as the first trip after restore.')
Path('cadence2/report.md').write_text(s)
