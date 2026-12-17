from results import *
src=Path('pathopt/start/README.md').read_text()
cur,prev=results('trim'),results('secondway')
m=med(cur)
a=src.index('**Performance.**')
b=src.index('## Start',a)
src=src[:a]+f'''**Performance.** Across six round trips from the settled checkpoint, Clock reopened in a median {m[0][0]:.3f} seconds and returning Home took {m[1][0]:.3f} seconds. First visible layer motion took a median {m[0][3]/1000:.2f} and {m[1][3]/1000:.2f} seconds respectively. The [real-time checks](#current-interaction-tests) still fail. The [repeated comparison](#repeated-comparison-on-the-settled-checkpoint) separates the first reopen after restore from subsequent ones.

'''+src[b:]
src=src.replace('Linked system JIT regions pass X0', '''When a register is used in just one basic block of a compiled region, the JIT can put its loads and stores inside that block. Other paths skip those accesses entirely. A loop or a register shared between blocks keeps the existing allocation. When a later instruction always overwrites an earlier result and nothing can exit between them, the JIT skips the intermediate store. It still commits the result before a possible fault or a write to watched code. It also tracks which fields of the deferred ARM64 condition flags can change and omits stores for fields that remain valid.

Linked system JIT regions pass X0''')
a=src.index('The first of the two test sessions on the release build')
b=src.index('### Mixed memory transfers and cold arithmetic',a)
tail=src[b:]
table='''| Session and cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for i,row in enumerate(cur):
 table+=f'| {i//3+1}.{i%3+1} | {cells(row)} |\n'
table+=f'| Median | {cells(m)} |\n'
passed,gap=stats(cur)
glog=Path('stretch/trim-gate.log').read_text()
g0,g1=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',glog).groups())
gpu=Path('stretch/trim-coverage.log').read_text()
def get(k):
 return int(re.search(k+": '([0-9]+)'",gpu).group(1))
assert all(get(x)>0 for x in 'resamples blends expansions masks tints halfSpans matrices packs'.split())
c,h=re.findall(r'frame candidate after ([0-9.]+) s',gpu)
assert all(f[3]>=250 for row in cur for f in row) and all(row[0][0]>=2 and row[1][0]>=1 for row in cur)
src=src[:a]+f'''Desktop Chromium ran the compact 640 × 1384 display with four Wasm workers and hardware WebGPU. The two fresh sessions each reopened a suspended Clock app three times. Each endpoint requires a new matching iOS image. First response counts only matching layer motion. The rate and gap measurements cover changed WebGPU canvas samples between the first and last layer draws. They exclude the waits at either end and do not measure physical display scanout.

{table}
{passed} of the twelve animations met both frame checks using unrounded measurements. The longest interval between distinct frames was {gap:.2f} ms. The final guest swap arrived a median {m[0][4]/1000:.2f} seconds after the last opening layer draw and {m[1][4]/1000:.2f} seconds after the last closing draw. All twelve actions missed both the response and matching surface deadlines.

A separate three-cycle test with the earlier limits of ten seconds and 15 FPS passed. It measured a median of {g0:.3f} seconds for Clock and {g1:.3f} seconds for Home. The included captures come from its last cycle after allowing four seconds for Clock and three for Home to settle. The Clock capture still shows clipped controls at the bottom. Timing to a recognizable surface cannot establish when all controls are drawn or the app is ready for further input.

A separate graphics test resumed the busier Interactive checkpoint. It exercised all eight GPU paths on {get("processedPixels"):,} pixels, including {get("matrices"):,} RenderBox matrices, {get("tints"):,} QuartzCore tints and {get("halfSpans"):,} half-float spans. Reopening Clock took {c} seconds and returning Home took {h} seconds. The longest interval between distinct frames on return was 3.02 seconds in this test.

### Repeated comparison on the settled checkpoint

The first pair ran the new build and then the prior release. The second pair reversed the order. The table shows medians in seconds for six actions per direction, then the first action after each restore and the four subsequent actions separately.

| Sample | Prior Clock | Current Clock | Prior Home | Current Home |
| --- | ---: | ---: | ---: | ---: |
'''
for label,fn in [('All',med),('First after restore',first),('Subsequent',later)]:
 x,y=fn(prev),fn(cur)
 src+=f'| {label} | {x[0][0]:.3f} | {y[0][0]:.3f} | {x[1][0]:.3f} | {y[1][0]:.3f} |\n'
src+=f'''
The median first motion changed from {med(prev)[0][3]:.0f} to {m[0][3]:.0f} ms on opening and {med(prev)[1][3]:.0f} to {m[1][3]:.0f} ms on closing. The prior build passed both frame checks in ten of twelve animations. Both later Clock and later Home medians were slightly slower on the new build. The amount of guest work varied across runs. Two sessions per build cannot establish a reliable change in application latency.

### ARM64 register traffic

In Chromium a branch bypasses 24 general registers on 255 out of 256 trips through a small test loop. The median for 262,144 trips was 2.10 ms on the previous build and 0.70 ms on this build. A separate four-region loop carries arithmetic, logical and directly written condition codes across indirect branches and CPU budget boundaries. The test checks all resulting counters. Native tests compare registers, exception events and RAM against single stepping, including a fault between two writes to the same register. The random system comparison included seeds 0 through 799.

{Path("pathopt/counts.md").read_text()}
'''+tail.replace('### Mixed memory transfers and cold arithmetic','### Earlier mixed memory transfers and cold arithmetic',1)
src=src.replace('The current release passed 422 Rust library and system tests, 47 native JIT tests','The current release passed 422 Rust library and system tests, 48 native JIT tests')
src=src.replace('The ARM64 check uses the single-core browser engine.', 'The ARM64 check uses the single-core browser engine. It exercises conditional register updates and passes flags through four translated regions.')
src=src.replace('sys_parity mixed_runs tlbi_forgets_grouped','sys_parity -- mixed_runs tlbi_forgets_grouped conditional_registers')
src=src.replace('A region entry can load several registers before the selected basic block runs. Most returns also require checking the address space and destination before jumping to the next compiled region. These are candidates for the next ARM64 profile. Region transitions are internal to the emulator and need not cross into JavaScript.', 'These are internal transitions between generated Wasm functions. A transition need not cross into JavaScript. The new placement of register loads and stores addresses part of this cost.')
assert len(src.splitlines())>580 and 'conditional_registers' in src and '48 native JIT tests' in src
Path('README.md').write_text(src)
