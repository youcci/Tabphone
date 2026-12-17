from pathlib import Path
import math
exec(Path('sprint/docs.py').read_text().split("a=parse('swift-strict')")[0])
def summary(name):
 rows=parse(name+'-strict')
 m=med(rows)
 table='''| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
 for i,row in enumerate(rows):
  table+=f'| {i+1} | {cells(row)} |\n'
 table+=f'| Median | {cells(m)} |\n'
 text=log(name+'-strict')
 frames,reade,read95=re.search(r'(\d+) SwapEnd frames, worker post through GPU completion in ms, median ([0-9.]+) p95 ([0-9.]+)',text).groups()
 clean=sum(1 for pair in rows for row in pair if row[1]>=60 and row[2]<=25)
 gap=max(row[2] for pair in rows for row in pair)
 return table,m,f'''{clean} of the six animations met both frame checks using unrounded measurements. The longest interval between distinct frames was {gap:.2f} ms. The final guest swap arrived a median {m[0][4]/1000:.2f} seconds after the last opening layer draw and {m[1][4]/1000:.2f} seconds after the last closing draw. Across {frames} swaps the median time from worker post through GPU completion was {reade} ms and the 95th percentile was {read95} ms.'''
name=sys.argv[1]
src=Path('hinge/measured.md').read_text()
a=src.index('**Performance.**')
b=src.index('## Start',a)
table,m,stats=summary(name)
src=src[:a]+f'''**Performance.** In three timed round trips from the settled checkpoint, Clock reopened in a median {m[0][0]:.2f} seconds and returning Home took {m[1][0]:.2f} seconds. First visible layer motion took a median {m[0][3]/1000:.2f} and {m[1][3]/1000:.2f} seconds respectively. The [real-time checks](#current-interaction-tests) still fail.

'''+src[b:]
src=src.replace('The generated Wasm handles signed', '''The JIT distinguishes lower-address jump targets by address space identifier (ASID) as well as table base. With 4 KiB granules, ASIDE1 and ASIDE1IS retire the matching lower contexts. The other processes keep their lower jump targets. The kernel can select the ASID from either table register and use eight or sixteen bits. The JIT still retires all shared upper contexts and flushes data translations on either operation. A missing invalidation record or a full flush retires all contexts.

The generated Wasm handles signed''')
src=src.replace('It includes PC-relative SIMD loads','It checks 32 successive instruction pages under matching and unrelated ASID invalidations. It also includes PC-relative SIMD loads')
a=src.index('The current build fixes two interruptions')
b=src.index('A separate full Chromium run',a)
src=src[:a]+'''Desktop Chromium ran the compact 640 × 1384 display with four Wasm workers and hardware WebGPU. These timings cover reopening a suspended Clock app. Each endpoint requires a new matching iOS image. First response counts only matching layer motion. The rate and gap measurements cover changed WebGPU canvas samples between the first and last layer draws. They exclude the waits at either end and do not measure physical display scanout.

'''+table+'\n'+stats+'''

The previous build took a median 4.874 seconds to reopen Clock and 4.016 seconds to return Home. It first showed motion after 1685 ms and 1119 ms respectively. Three actions in each direction per build are too few to establish a reliable change in app latency.

The separate graphics test resumed the busier Interactive checkpoint. It exercised all eight GPU paths on 2,638,644 pixels, including 379 RenderBox matrices, 50 QuartzCore tints and 12 half-float spans. Reopening Clock took 11.734 seconds and returning Home took 10.940 seconds.

### ARM64 address space tests

In the single-core browser test, a loop over 32 instruction pages invalidates another ASID on each lap. The previous build needed 507,649 successful branch resolutions and took a median 3.5 ms per 65,536 branches. This build needed zero such resolutions and took 1.7 ms. Invalidating the current ASID still produced all 507,649 resolutions and took 3.7 ms in each build. A native test also remapped both code and data under the current 16-bit ASID. The interpreter and JIT agreed across 24 seeds.

In two instrumented Clock round trips the number of full code cache context resets due to translation invalidations went from 1,048 to eight. All eight occurred when the invalidation log overflowed and required a full reset. Those diagnostic runs executed 9.15 and 7.69 billion instructions respectively, so their counts reflect different amounts of guest work.

The release passed 421 Rust library and system tests, 45 native JIT tests and 32 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored.

### Before selective ASID invalidation

'''+src[a:b].replace('The current build fixes','This build fixed')+src[b:]
Path('hinge/'+name+'-docs.md').write_text(src)
