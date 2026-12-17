from pathlib import Path
import json,hashlib
orig=Path('pulse/orig')
detail=Path('pulse/detail.md').read_text()
a,b=[json.loads(Path('pulse/'+f+'/metrics.json').read_text()) for f in ['profile','checked']]
sha=hashlib.sha256(Path('pulse/wake/Tabphone.html').read_bytes()).hexdigest()
labels={'home':'Full-color Home','clock':'World Clock','stopwatch':'Stopwatch from World Clock','back':'Home from Clock','settings':'Settings','after-settings':'Home from Settings','panel':'Control Center from Home','dismiss':'Home button to dismiss Control Center'}
def tm(k,x):
 t=x[k]['time']
 return (str(int(t//60))+' min '+str(round(t%60))+' s') if k=='home' else f'{t:.1f} s'
def get(k,x):return tm(k,x) if k in x else '—'
detail+='''
#### Cold boot and interaction

The release HTML has SHA-256 `'''+sha+'''`. The comparison used four browser workers, the stock 1170 × 2532 display, build 24B156, hardware WebGPU and a fresh overlay without a checkpoint. Both builds translated the new blur shader from the same guest disk. The earlier CPU build had temporary profiling instrumentation. The release includes the opt-in counters described below.

| First visible result | Prior JIT with blur fix | Updated build |
| --- | ---: | ---: |
'''
for k,v in labels.items():detail+=f'| {v} | {get(k,a)} | {get(k,b)} |\n'
detail+='''
These are observations from individual runs. The test samples the actual canvas about every two seconds at boot and every 0.75 seconds during interaction, plus capture time. It waits five seconds between steps. Some builds and tests ran during the earlier startup. The runs also differed in wake timing. They cannot isolate the effect of the JIT on boot time or predict animation frame rates.

One additional run of this release reached Home with a black wallpaper. The harness had sent a swipe while the Apple logo was still visible. The guest reported that CollectionsPoster exited with signal 9. The cause of that exit is unknown. That run was stopped after 14 minutes without a full-color Home result. The revised test waits for a visible Lock Screen and a completed glass draw before swiping. If the screen sleeps, use Wake and wait for the wallpaper and lock controls before using Swipe up.

#### Profile samples

| Window | Main-core resolutions to compiled code, prior → updated | Updated core 0 cold exits | Updated command processing | Upload preparation | Submit and wait | Writeback |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for k in ['clock','settings','panel']:
 if k not in b:continue
 r=b[k]
 detail+=f"| {labels[k]} | {a[k]['hits']:.2f} M → {r['hits']:.2f} M | {r['cold']:.2f} M | {r['cmd']:.2f} s | {r['upload']:.2f} s | {r['wait']:.2f} s | {r['copy']:.2f} s |\n"
detail+='''
These windows use the closest two-second samples. JIT counters cover the coordinating ARM64 core. A cold exit sends execution to the interpreter. WebGPU command time includes encoding, upload and readback preparation, validation, submission, queue and mapping waits, and writing shared data back. It can overlap guest CPU execution. These times are measured at the browser bridge and cannot be treated as GPU execution time.

Set `PROFILE_JIT=1` when running `app/benchmark-metal.mjs` to capture cumulative counters in `profile.jsonl` in the output directory. Subtract successive samples to obtain interval totals. The `elapsed` field uses milliseconds from Start. The `steps` field covers all cores. For manual collection, append `#jit-profile` to the launch URL before starting the VM and enable debug messages in the browser console. Normal launches do not collect this trace.

'''
if Path('pulse/extra.md').exists():detail+=Path('pulse/extra.md').read_text()+'\n\n'
for dest in [Path('README.md'),Path('vgpu/performance.md')]:
 s=(orig/dest.name).read_text()
 s=s.replace('now checks 37 fragment programs.', 'now runs 39 cases, including two checks of the single-pass blur.')
 s=s.replace('### Browser performance with Experimental Metal\n\n', '### Browser performance with Experimental Metal\n\n'+detail.replace('### Experimental Metal crash and ARM64 profiling','#### Experimental Metal crash and ARM64 profiling')+'#### Earlier measurements\n\n')
 dest.write_text(s)
