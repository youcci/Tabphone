from pathlib import Path
from statistics import median
import re,sys
def log(name):return Path('stretch/'+name+'.log').read_text()
def parse(name):
 s=log(name)
 nums=lambda pat:[float(v) for v in re.findall(pat+r'([0-9.]+)',s)]
 rows=[]
 for i,kind in enumerate(['clock','home']):
  keys=['  fps: ','  maxGapMs: ','first visible layer change in ms ','  tailMs: ','  ms: ','millionInstructions: ']
  series=[nums(kind+' frame candidate after ')]+[nums(k)[i::2] for k in keys]
  assert all(len(t)==3 for t in series),[name,kind,[len(t) for t in series]]
  rows.append(list(zip(*series)))
 assert s.count('live final swap true')==6
 return list(zip(*rows))
def med(rows):
 return [[median(x[direction][i] for x in rows) for i in range(7)] for direction in [0,1]]
def cells(row):
 l,r=row
 return f'{l[0]:.3f} s | {r[0]:.3f} s | {l[3]:.0f} ms | {r[3]:.0f} ms | {l[1]:.2f} | {r[1]:.2f} | {l[2]:.1f} ms | {r[2]:.1f} ms'
a=parse('swift-strict')
control=parse('pace-control-repeat')
m=med(a)
r=med(control)
original=Path('sprint/pace.md').read_text()
head,old=original.split('### Current interaction tests\n\n')
head=re.sub(r'\*\*Performance\.\*\* In six timed.*',f'**Performance.** In three timed round trips from the settled checkpoint, Clock reopened in a median {m[0][0]:.2f} seconds and returning Home took {m[1][0]:.2f} seconds. First visible layer motion took a median {m[0][3]/1000:.2f} and {m[1][3]/1000:.2f} seconds respectively. The [real-time checks](#current-interaction-tests) still fail.',head)
head=head.replace('The jump cache mixes the address space and higher program counter bits into its index.', 'The jump cache combines the full program counter and address space using a 64-bit multiplication. The high bits of the product select a pair of entries. This spreads out targets with regularly spaced addresses.')
head=head.replace('Groups of three or more consecutive fixed-offset ARM64 paired loads or stores can share a page lookup.', 'Two or more successive fixed-offset ARM64 memory instructions can share a page lookup. The generated code handles single and paired integer transfers and pairs of 128-bit vector registers. It requires the same width, direction and base but permits sparse or descending offsets.')
head=head.replace('QuartzCore uses reciprocal square root estimates when drawing masks.', '''The JIT recognizes two successive Newton refinements of a four-lane FP16 reciprocal square root inside one basic block. The six operations still count as six guest instructions. A per-worker table indexed by all 16 input bits stores the intermediate and final results and exception flags using the ARM reference routines. The helper verifies the incoming estimate in every lane before writing either destination. Nondefault FPCR, profiling or a mismatch takes the original six instruction paths.

QuartzCore uses reciprocal square root estimates when drawing masks.''')
head=head.replace('At most two such updates can span a release, each requiring recent motion.', 'Before release, one intermediate swap can use the pose of two matching window planes reported less than a second ago. At most two updates can span a release, each requiring recent motion. The renderer submits the texture upload when the swap arrives. It draws the new surface on the next scheduled layer frame or immediately if no frame is scheduled. A moving track that receives a new destination retains up to one 60 Hz frame of elapsed time since the last draw.')
intro=old[:old.index('| A1')].replace('Two fresh desktop Chromium sessions on this Mac ran three Clock round trips each','A fresh desktop Chromium session on this Mac ran three Clock round trips')
s=head+'### Current interaction tests\n\n'+intro
for j,row in enumerate(a): s+=f'| {j+1} | {cells(row)} |\n'
s+=f'| Median | {cells(m)} |\n'
rate=[float(x) for x in re.findall(r'hz: ([\d.]+)',Path('sprint/rate.log').read_text())]
assert len(rate)==2
strict=log('swift-strict')
frames,reade,read95=re.search(r'(\d+) SwapEnd frames, worker post through GPU completion in ms, median ([0-9.]+) p95 ([0-9.]+)',strict).groups()
gate,coverage=[log('swift-'+x) for x in ['gate','coverage']]
assert 'AssertionError' not in gate+coverage
cg,hg=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',gate).groups())
cc,hc=map(float,re.findall('frame candidate after ([0-9.]+)',coverage))
jobs={k:int(v) for k,v in re.findall("  ([a-zA-Z]+): '([0-9]+)'",coverage)}
drag=Path('sprint/drag.log').read_text()
events,latency=re.search(r'(\d+) events, median worker handoff in ms ([\d.]+)',drag).groups()
s+=f'''
The same browser drew an ordinary canvas without the emulator at {rate[0]:.2f} and {rate[1]:.2f} Hz in two separate measurements around the control run. The browser's animation callback rate limits the WebGPU layer animation. The test still requires 60 FPS and a gap of at most 25 ms. All six animations missed those checks.

The previous build in a separate fresh Chromium session on the same host took a median {r[0][0]:.3f} s to reopen Clock and {r[1][0]:.3f} s to return Home. First motion took {r[0][3]:.0f} and {r[1][3]:.0f} ms. Its layer rates were {r[0][1]:.2f} and {r[1][1]:.2f} FPS. Each session has just three samples per direction, which is too few to establish a consistent end-to-end speedup. The earlier series below ran with a faster display refresh.

From the worker posting a direct swap to GPU completion, the median across {frames} frames was {reade} ms and the 95th percentile was {read95} ms. A separate drag test recorded {events} pointer events with a median {latency} ms from the page to the emulator worker. The guest still has to process the input. After the last layer draw, Clock took a median {m[0][4]/1000:.2f} seconds to appear and Home took {m[1][4]/1000:.2f} seconds.

The estimated median instruction counts were {m[0][6]/1000:.2f} billion for Clock and {m[1][6]/1000:.2f} billion for Home, including background tasks. The stricter timing test in `app/measure.mjs` uses live guest swaps for both endpoints. A separate three-cycle run passed the earlier target of under ten seconds for each action and at least 15 FPS during motion. Its median times were {cg:.3f} s and {hg:.3f} s.

The busier Interactive checkpoint took {cc:.3f} s to reach Clock and {hc:.3f} s to return Home. This separate graphics coverage run exercised all eight GPU paths on {jobs['processedPixels']:,} pixels, including {jobs['tints']} QuartzCore BGRA8 transforms and {jobs['halfSpans']} half-float sampling jobs.

### Isolated CPU measurements

In Chromium, an eight-block branch loop deliberately placed at addresses that collided under the previous index produced 589,767 jump-cache evictions across nine samples in the previous build and zero with the new index. The median for 65,536 branches after warm-up changed from 1.7 to 0.2 ms. A loop with signed loads, sparse offsets and paired transfers went from 0.5 to 0.4 ms per 65,536 iterations. A separate comparison with and without the FP16 refinement shortcut took 1.3 and 7.9 ms respectively for 65,536 iterations. Browser timer resolution limits these short measurements.

The release passed 420 Rust library and system tests, 44 native JIT tests and 30 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. A new exhaustive test compared both destination vectors and cumulative flags against the ARM interpreter for all 65,536 half inputs. The memory checks covered a partly completed store sequence followed by an unmapped page, a load changing the base, and an alignment fault after warm-up.

### Earlier interaction results

'''
s+=old[old.index('Two fresh desktop Chromium'):].replace('### Correctness and remaining work','### Earlier correctness checks',1)
s=s.replace('node app/check-display.mjs\n','node app/check-display.mjs\nnode app/check-cadence.mjs\n')
Path('README.md').write_text(s)
print('release',cells(m))
print('control',cells(r))
