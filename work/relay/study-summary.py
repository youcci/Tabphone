from pathlib import Path
import re
exec(Path('relay/analysis.py').read_text().rsplit('for (kind,p),vs',1)[0])
out="""### How much compilation happens after restore

A separate instrumented session sampled the workers at input and when the guest supplied the first matching layer geometry. Counts cover all four cores. The times in the last column sum synchronous module compilation and instantiation on the publishing workers. They exclude adoption on other workers, generation of the Wasm code, later compiler work in Chromium and time spent executing the code. Workers run concurrently, and secondary workers only publish JavaScript counters on periodic yields. These estimates cannot be subtracted from elapsed time.

| Action | ARM64 instructions | JIT share | New Wasm modules | New Wasm code | Compiler time |
| --- | ---: | ---: | ---: | ---: | ---: |
"""
for i in range(3):
 for action,k in [('Clock','expand'),('Home','collapse')]:
  s=dict(zip(names,d[k,0][i]))
  out+=f"| {action} {i+1} | {s['executed']/1e6:.0f} million | {100*s['jit_steps']/s['executed']:.1f}% | {s['modulesJS']:,} | {s['bytes']/1e6:.1f} MB | {s['compileUs']/1000:.0f} ms |\n"
out+="""
No code budget evictions occurred during these six actions. The three Home swipes reached their first matched geometry before submitting any of the eight accelerated image operations. The openings had zero, two and zero such submissions respectively. Increasing the number of GPU image operations would have little effect on that part of these runs.
"""
if all(Path(f'relay/{x}-first.log').is_file() and 'Median seconds' in Path(f'relay/{x}-first.log').read_text()for x in ['early','small','selective']):
 out+="""
Three additional sessions varied the number of entries required before compiling a block without a saved hint and the target number of regions per module. Each row gives the medians of one three-cycle session. These are exploratory runs.

| Entries | Batch | Clock | Home | Opening response | Closing response |
| ---: | ---: | ---: | ---: | ---: | ---: |
"""
 for name,threshold,batch in [('early',40,24),('small',96,8),('selective',192,24)]:
  log=Path('relay/'+name+'-first.log').read_text()
  a,b=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',log).groups())
  times=list(map(float,re.findall('first visible layer change in ms ([0-9.]+)',log)))
  assert len(times)==6
  out+=f"| {threshold} | {batch} | {a:.3f} s | {b:.3f} s | {statistics.median(times[::2]):.0f} ms | {statistics.median(times[1::2]):.0f} ms |\n"
 out+="\nNone of the settings met the response and completion deadlines. The release keeps the existing threshold of 96 and batch of 24 for multi-core restores.\n"
Path('relay/study.md').write_text(out)
