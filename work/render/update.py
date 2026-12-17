from pathlib import Path
from statistics import median
import re
def values(kind,i):
 s=Path(f'render/{kind}{i}.log').read_text()
 clock,home=map(float,re.findall(r'candidate after (\d+\.\d+) s',s))
 p=int(re.search(r"processedPixels: '(\d+)'",s)[1])
 gpu=float(re.search('ms, median (\\S+) p95',s)[1])
 cache=int(re.search(r'cached draws \((\d+) pixels\)',s)[1]) if kind!='precomp' else 0
 return clock,home,p,cache,gpu
def setof(kind):
 t=[values(kind,i) for i in [1,2,3]]
 return t+[list(map(median,zip(*t)))]
a,b,c=[setof(k) for k in ('precomp','renderjit','rowjit')]
data='''### Browser graphics comparison

The previous build, the initial QuartzCore translation and the release with row reuse all ran in fresh Chromium processes on the same Apple Silicon Mac. All trials used four Wasm CPU workers, WebGPU at 640 × 1384 and the same private checkpoint. Clock had run before the save. Times start at the tap or swipe and end at GPU queue completion for the first matching guest frame. The four-second hold before the swipe is excluded.

The first two builds ran in pairs. The earlier build ran first in trials 1 and 3. The last three trials measured the release separately, after revising the sampler. Trial 3 of the release used the packaged launcher logic and captured both screens. Each run used one local page request. Only one benchmark guest ran at a time.

| Trial | Previous Clock | Previous Home | Initial Clock | Initial Home | Release Clock | Release Home |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for i,row in zip([1,2,3,'Median'],zip(a,b,c)):
 data+=f'| {i} | '+' | '.join(f'{v:.2f} s' for item in row for v in item[:2])+' |\n'
def describe(k):
 delta=100*(c[-1][k]/a[-1][k]-1)
 return f'{abs(delta):.1f}% '+('longer' if delta>0 else 'shorter')
data+=f'''
The median wait to reopen Clock was {describe(0)} than before this graphics change. The wait to return Home was {describe(1)}. The large spread, the small sample and the separate follow-up runs limit what can be inferred about real-world speed. Neither interaction is close to real time. These results cover a warm app and a single swipe, with no cold-launch estimate.

| Trial | Previous GPU pixels | Release GPU pixels | Release pixels from cache | Release swap delivery, median |
| --- | ---: | ---: | ---: | ---: |
'''
for i,(old,cur) in zip([1,2,3,'Median'],zip(a,c)):
 data+=f'| {i} | {old[2]:,} | {cur[2]:,} | {cur[3]:,} | {cur[4]:.2f} ms |\n'
data+='''
GPU pixels count completed WebGPU image operations, excluding display presentation. Each draw counts its output samples, including repeated draws at the same location. The cache column is the last available worker sample and counts only outputs copied from verified previous GPU results. Most small draws ran in Wasm. Swap delivery measures the interval from a worker posting the finished surface to GPU queue completion. It excludes time spent waiting for the guest to produce the surface.

'''
src=Path('render/unmeasured.md').read_text()
src=src.replace('### QuartzCore and vImage checks',data+'### QuartzCore and vImage checks')
src=src.replace('For image operations,','For horizontal and edge-clamped sampling the worker reads contiguous spans. When the transform changes source rows, it keeps two small windows of up to eight pixels each. The windows are discarded after the draw.\n\nFor image operations,')
src=src.replace('An instrumented development build sampled', '''The isolated Wasm tests verify 1,048,295 source-over pixels, all 65,536 pairs of interpolation weights, half conversion, rounding and exception handling. In 2,520 generated spans with forward, reverse and clamped coordinates, the two-row sampler made 979,550 source reads for 3,924,000 neighbor pairs. All sampled bytes matched uncached reads. This is a count of fetch calls in a test workload. It does not measure application latency.

An instrumented development build sampled''')
src=src.replace('The additional browser test uses','Run `node app/check-pixels.mjs` to test the Wasm graphics routines without a guest or GPU. It builds an isolated test module under `Vetro/target` with the same Rust toolchain. The additional browser test uses')
Path('README.md').write_text(src)
print(data)
