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
name=sys.argv[1]
a=parse(name+'-strict')
b=parse(name+'-repeat')
r=med(parse('control-repeat'))
q=med(b)
m=med(a+b)
head=Path('rhythm/head.md').read_text()
tail=Path('rhythm/tail.md').read_text()
readback=[re.search(r'(\d+) SwapEnd frames, worker post through GPU completion in ms, median ([0-9.]+) p95 ([0-9.]+)', log(x)).groups() for x in [name+'-strict',name+'-repeat']]
press=[x.split('│')[5].strip() for l in [name+'-strict',name+'-repeat'] for x in log(l).splitlines() if re.match('│ [012] ',x)]
assert len(press)==6
measured=[float(x) for x in press if x!='null']
def frames(d):return f'{d[0]} frames with a median of {d[1]} ms and a 95th percentile of {d[2]} ms'
passing=sum(1 for row in a+b for x in row if x[1]>=60 and x[2]<=25)
gate,coverage=[log(name+'-'+suffix) for suffix in ['gate','coverage']]
assert 'AssertionError' not in gate+coverage
cg,hg=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',gate).groups())
cc,hc=map(float,re.findall('frame candidate after ([0-9.]+)',coverage))
jobs={k:int(v) for k,v in re.findall("  ([a-zA-Z]+): '([0-9]+)'",coverage)}
drag=Path('rhythm/drag.log').read_text()
events,latency=re.search(r'(\d+) events, median worker handoff in ms ([\d.]+)',drag).groups()
s='''The stricter target is still open. Each action needs its first matching visible layer motion within 250 ms, Clock in under two seconds and Home in under one second. Every animation needs at least 60 frames per second with no interval over 25 ms between changed frames.

Two fresh desktop Chromium sessions on this Mac ran three Clock round trips each with four Wasm workers, hardware WebGPU and the same compact 640 × 1384 saved system. Clock was already suspended. These measurements cover reopening that app. Other apps and first launches may take longer.

Only a matching live guest image ends each action. Response measures the first visible motion of the matching layer. The gaps are the longest intervals between changed animation frames. The rates cover the WebGPU layer animation between guest updates and exclude the wait for the first layer and the final guest frame.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for k,series in [('A',a),('B',b)]:
 for j,row in enumerate(series):s+=f'| {k}{j+1} | {cells(row)} |\n'
s+=f'| Median | {cells(m)} |\n'
s+=f'''
Across both runs, {passing} of 12 animations passed both the 60 FPS and 25 ms checks before rounding. After the last layer draw, Clock still took a median {m[0][4]/1000:.2f} seconds to appear and Home took {m[1][4]/1000:.2f} seconds. The medians are computed independently. The display can interpolate real layer changes before the app is ready for input.

Run A measured {frames(readback[0])} from the worker posting a direct swap to GPU completion. Run B measured {frames(readback[1])}. The guest visibly dimmed the Clock icon on {len(measured)} of the six taps. That separate observation does not count as a transition. A separate drag test recorded {events} pointer events with a median {latency} ms from the page to the emulator worker. The guest still has to process the touch and produce an image.

In a separate control session on this Mac, the previous release ran the same three-cycle test. Its medians were {r[0][0]:.3f} s for Clock and {r[1][0]:.3f} s for Home. Run B had medians of {q[0][0]:.3f} s and {q[1][0]:.3f} s. Three cycles in each session are insufficient to establish a general speedup. In a separate three-cycle test this release passed the earlier target of under ten seconds for each action and at least 15 FPS during motion. Its medians were {cg:.3f} s and {hg:.3f} s.

The busier Interactive checkpoint took {cc:.3f} s to reach Clock and {hc:.3f} s to return Home. That separate graphics coverage run exercised all eight GPU paths on {jobs['processedPixels']:,} pixels. This included {jobs['tints']} QuartzCore BGRA8 transforms and {jobs['halfSpans']} half-float sampling jobs. The workers still handle most short spans locally to avoid waiting on GPU readback.

### Correctness and remaining work

The release passed 419 Rust library and system tests, 43 native JIT tests and 29 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. The display checks exercised WebGPU and Canvas fallback. The threaded ARM64 test executed 1,000,000 instructions with a second core parked. The instruction counter reported 1,000,000.

The Wasm color cache agreed with the emulator’s ARM64 arithmetic for 136,031 pixels. WebGPU accepted 113,438 with no mismatches and returned 22,593 to Wasm for exact evaluation. Both WebGPU and Wasm passed 67,968 sampling cases per test, including all 63,488 finite 16-bit components. Separate local checks executed the original guest loops inside Chromium against the same reference arithmetic. All bytes matched. Guest code and private traces are excluded from this package.

A diagnostic run before the final presentation change logged instruction counts at input, at the first and last matched layer commands and at the final swap. Across three Clock round trips the worker executed 279–369 million instructions before the first opening command and 248–257 million before the first closing command. No compute shader finished in either initial interval. After the last opening command the guest executed another 1.52–2.30 billion instructions before the Clock surface was ready. This separates two different opportunities for improvement. The first is CPU execution and synchronization before a layer can move. The second is translating more of the drawing that produces the app's own image.

The median estimated work for the six timed actions in each direction was {m[0][6]:,.0f} million ARM64 instructions to reopen Clock and {m[1][6]:,.0f} million to return Home. This includes other guest tasks. The timing check in `app/measure.mjs` reports the delay before visible motion and the wait after the last animated frame separately.

'''
head=re.sub(r'\*\*Performance\.\*\* In six timed.*',f'**Performance.** In six timed round trips from the settled checkpoint, Clock reopened in a median {m[0][0]:.2f} seconds and returning Home took {m[1][0]:.2f} seconds. Median layer animation rates were {m[0][1]:.2f} FPS opening and {m[1][1]:.2f} FPS closing. The stricter [interaction checks](#current-interaction-tests) still fail.',head)
Path('README.md').write_text(head+s+tail)
print('six runs',cells(m))
print('control',cells(r))
print('repeat',cells(q))
print('passed',passing,'dimming',measured)
