from pathlib import Path
src=Path('stretch/docs.py').read_text()
s=src.replace("Path('stretch/results.md')","Path('march/table.md')")
exec(s)
p=Path('README.md')
s=p.read_text().replace('## Start on a Mac','''**Performance.** In six timed Clock round trips from the settled checkpoint, median time was 5.71 seconds to the app and 4.21 seconds back to Home. The median layer animation rate was about 60 FPS. The stricter [interaction checks](#current-interaction-tests) still fail.

## Start on a Mac''',1)
s=s.replace('For horizontal and edge-clamped sampling the worker reads contiguous spans.', '''The Wasm graphics path validates each destination span and brings any deferred RAM pages into memory without copying the old destination into a throwaway buffer. Write permission, watched code, snapshot traps and overlap checks still apply. When a job needs destination colors for blending, it still reads them as an input. Every translated routine and the vImage packing table are reread through guest mappings. The first call checks the expected fingerprint. Subsequent calls compare every byte with the verified sequence kept privately on that CPU. Failure falls back to normal ARM64 execution.

For horizontal and edge-clamped sampling the worker reads contiguous spans.''',1)
s=s.replace('A separate profiling run covered the first 2.6 seconds after the tap.', '''The guest dimmed the Clock icon at 255 ms and 226 ms on the last two taps of run B. No isolated dimming was detected on the other four taps. This visible feedback preceded the animation. In run B the median time from worker post to GPU completion was 3.32 ms across 119 direct swaps.

A separate profiling run sampled 2.6 seconds beginning around the tap.''',1)
p.write_text(s)
for n in ('ship','verify'):
 s=Path('stretch/'+n+'.sh').read_text().replace('stretch/synced','stretch/guard-release').replace('zsh stretch/verify.sh','zsh march/verify.sh')
 Path('march/'+n+'.sh').write_text(s)
