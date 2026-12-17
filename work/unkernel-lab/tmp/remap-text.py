from pathlib import Path
import json
out=Path('../../outputs')
j=json.loads((out/'Tabphone-remap-launches.json').read_text())
runs=[r for r in j['runs'] if 'report'in r]
titles={'remap':'Revalidate mappings','spare':'Overflow for compiled blocks','guard':'Protect earlier'}
print('''#### Boot and interaction times with the new CPUs

The [complete trial log](Tabphone-remap-launches.json) includes the unsuccessful starts. The table shows separate cold sessions that completed all checks. Automatic recovery was off and the display connection deadline was 60 seconds. Each session used 16 CPU workers, the same accelerated Carryseed v0.3.1 guest, normal guest time and the same WebGPU features, including two-plane texture support. Only the system CPU kernel changed among the checksummed runtime assets. The three experiments are based on `fold`. The current lab launcher uses the separate `near` build.

| Build | Home with wallpaper | First Clock | First Settings | Clock reopen | Swipe to Home | Changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |''')
for i,r in enumerate(runs):
    n=r['report']
    title=titles.get(r['kernel'],'Repeat control' if i else 'Control')
    print(f"| [{title}]({n}) | {r['homeSeconds']:.2f} s | {r['clockMs']/1000:.2f} s | {r['settingsMs']/1000:.2f} s | {r['clockReopenMs']/1000:.2f} s | {r['swipeHomeMs']/1000:.2f} s | [{r['changes']}]({n[:-5]}-motion.json) | {r['largestGapMs']/1000:.2f} s |")
print('''
Clock reopens are the median of four verified launches. Swipe times are the median of seven verified returns from Clock or Settings. Changes are visible differences in the sampled icon rows during the central eight seconds of a drag. A fast initial canvas update can still be the previous app. The separate timing test below uses five swipes from Stopwatch to Home.

| Build | Next update | First submitted Home frame | JIT requests | Browser compilations | Total synchronous compilation |
| --- | ---: | ---: | ---: | ---: | ---: |''')
for i,r in enumerate(runs):
    title=titles.get(r['kernel'],'Repeat control' if i else 'Control')
    print(f"| {title} | {r['firstUpdateMs']:.0f} ms | {r['firstHomeSubmissionMs']:.0f} ms | {r['attempts']:,} | {r['browserCompiles']:,} | {r['browserCompileMs']/1000:.2f} s |")
print('''
The compilation columns cover each whole session up to the last periodic reading. They count requests, subtract module cache hits and sum time inside the browser's synchronous WebAssembly module constructor across workers. They exclude guest code generation, background browser optimization and subsequent execution. A longer session gives the VM more time to compile. None of these totals measures time saved on the critical path of an individual gesture.
''')
