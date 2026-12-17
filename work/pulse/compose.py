from pathlib import Path
import json,csv,hashlib
orig=Path('pulse/orig')
detail=Path('pulse/detail.md').read_text()
a,b,c,d=[json.loads(Path('pulse/'+f+'/metrics.json').read_text()) for f in ['profile','wake','checked','settings']]
for k in ('settings','after-settings'):b.pop(k,None)
sha=hashlib.sha256(Path('pulse/wake/Tabphone.html').read_bytes()).hexdigest()
labels={'home':'Full-color Home','clock':'World Clock','stopwatch':'Stopwatch from World Clock','back':'Home from Clock','settings':'Settings','after-settings':'Home from Settings','panel':'Control Center from Home','dismiss':'Home button to dismiss Control Center'}
def get(k,x):
 if k not in x:return '—'
 t=x[k]['time']
 return f'{round(t)//60}m {round(t)%60:02d}s' if k=='home' else f'{t:.1f} s'
detail+='''
#### Cold boot and interaction

The release HTML has SHA-256 `'''+sha+'''`. The comparison used four browser workers, build 24B156, the stock 1170 × 2532 display, hardware WebGPU and a fresh overlay without a checkpoint. All builds translated the new blur shader from the same guest disk. The earlier CPU build had temporary profiling instrumentation. The release includes the opt-in counters described below.

| First visible result | Prior JIT with blur fix | Updated A | Updated B | Settings first |
| --- | ---: | ---: | ---: | ---: |
'''
for k,v in labels.items():detail+=f'| {v} | {get(k,a)} | {get(k,b)} | {get(k,c)} | {get(k,d)} |\n'
detail+='''
Each column is one run. A dash means no valid measurement. The test samples the actual canvas about every two seconds at boot and every 0.75 seconds during interaction, plus capture time. It waits five seconds between steps. Some builds and tests ran during the earlier startup. The runs also differed in wake timing and the number of background tasks. The figures cannot isolate the effect of the JIT on boot time or predict animation frame rates.

- In A, the Settings detector matched the shrinking Home icons during launch. Both Settings timings have been excluded. The corrected detector requires the pale header and list background. Control Center opened after the interrupted launch.
- In B, tapping Settings after Stopwatch and Home produced a black launch screen with a status bar. The test timed out after 110 seconds. For roughly the last 80 seconds guest execution continued without a new Metal submission. There was no reported pipeline rejection during that interval.
- One more run of the updated HTML reached Home with black wallpaper. The guest reported that CollectionsPoster exited with signal 9. That run was stopped after 14 minutes without a full-color result. Both A and B recovered after similar process exits. The cause remains unknown. The test now waits for the Lock Screen before swiping, with a fallback after 70 seconds of lock compositor activity. When using the launcher, wait for the wallpaper and lock controls after Wake before using Swipe up.

#### Profile samples

| Window | Core 0 resolutions to compiled code | Core 0 cold exits | Command processing | Upload preparation | Submit and wait | Writeback |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for name,run in [('Prior',a),('A',b),('B',c),('Settings first',d)]:
 for k in ['clock','settings','panel']:
  if k not in run:continue
  r=run[k]
  detail+=f"| {name} · {labels[k]} | {r['hits']:.2f} M | {r['cold']:.2f} M | {r['cmd']:.2f} s | {r['upload']:.2f} s | {r['wait']:.2f} s | {r['copy']:.2f} s |\n"
detail+='''
The nearest two-second samples bound these windows. JIT counters cover the coordinating ARM64 core. A cold exit sends execution to the interpreter. WebGPU command time includes encoding, upload and readback preparation, validation, submission, queue and mapping waits, and writing shared data back. It can overlap guest CPU execution. These times are measured at the browser bridge and cannot be treated as GPU execution time.

Clock processed about 14.6 billion guest instructions in the baseline window and 22.0 and 21.4 billion on the two updated runs. Despite higher instruction throughput and fewer repeated target resolutions, app delays varied considerably. Control Center still spent several seconds preparing and completing GPU commands. Reusing the upload buffer reduces allocation churn but does not reduce bytes moved. Reducing the number of interpreted cold blocks and transfers of unchanged texture data are the next performance targets. Transferred textures need a reliable guest-side indication of changes before reusing prior contents.

Set `PROFILE_JIT=1` when running `app/benchmark-metal.mjs` to capture cumulative counters in `profile.jsonl` in the output directory. Subtract successive samples to obtain interval totals. The `elapsed` field uses milliseconds from Start. The `steps` field covers all cores. Set `SETTINGS_FIRST=1` to omit Clock and test Settings first. For manual collection, append `#jit-profile` to the launch URL before starting the VM and enable debug messages in the browser console. Normal launches do not collect this trace.

'''
if Path('pulse/extra.md').exists():detail+=Path('pulse/extra.md').read_text()+'\n\n'
for dest in [Path('README.md'),Path('vgpu/performance.md')]:
 s=(orig/dest.name).read_text()
 s=s.replace('now checks 37 fragment programs.', 'now runs 39 cases, including two checks of the single-pass blur.')
 s=s.replace('### Browser performance with Experimental Metal\n\n', '### Browser performance with Experimental Metal\n\n'+detail.replace('### Experimental Metal crash and ARM64 profiling','#### Experimental Metal crash and ARM64 profiling')+'#### Earlier measurements\n\n')
 dest.write_text(s)
with open('../outputs/Tabphone-JIT-results.csv','w') as f:
 out=csv.writer(f)
 out.writerow(['Run','First visible result','Latency (seconds)','Sample window (seconds)','Guest instructions (billions)','Core 0 compiled instructions (billions)','Core 0 hot resolutions (millions)','Core 0 resolves (millions)','Core 0 partial invalidations (millions)','Core 0 cold exits (millions)','Compile (ms)','Submissions','Command time (s)','Upload prep (s)','Wait (s)','Writeback (s)','Received (GB)','Sent (GB)','Staging reused (GB)','Disk reads (MB)'])
 for run,metrics in [('Prior JIT with shader fix',a),('Updated A',b),('Updated B',c),('Settings first',d)]:
  for k,r in metrics.items():
   if k in labels:out.writerow([run,labels[k],*r.values()])
