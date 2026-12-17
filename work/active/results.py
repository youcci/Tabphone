from pathlib import Path
src=Path('README.md')
s=src.read_text()
a=s.index('In this workspace it then checks')
b=s.index('You can always add',a)
s=s[:a]+'''In this workspace it then checks `../work/checkpoints/Settled.tps` (the measured Home Screen), `../work/checkpoints/Interactive.tps` and finally the original `../work/checkpoints/Tabphone.tps`. The shortcut is called `Tabphone.tps` in each case. '''+s[b:]
s=s.replace('The launcher retains the original TAB2 checkpoint by default.', 'The earlier TAB2 checkpoint remains available as a fallback.')
a=s.index('### Browser build with indexed address invalidation')
s=s[:a]+Path('active/results.md').read_text()+'### Earlier browser build with indexed address invalidation'+s[a+len('### Browser build with indexed address invalidation'):]
s=s.replace('Set `MILESTONE=1` alongside `DIRECT=1 WEBGPU=1` to check both interaction times against 10 seconds and run the layer frame-rate checks. The command reports all missed targets. It is expected to fail on the tested Mac while timing is above the target.', '''Run the timing gate on the settled checkpoint with a fresh launcher URL.

```sh
MILESTONE=1 WEBGPU=1 CYCLES=3 node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

This checks both interaction times, both layer frame rates, WebGPU, delivery of direct swaps and GPU source-over work. For additional graphics coverage run `DIRECT=1 WEBGPU=1 RENDER=1 MATRIX=1` on the earlier Interactive checkpoint. It exercises more effects. For example, a settled run passed the timing thresholds in 7.715 and 6.184 seconds but failed the additional coverage check because no half expansion ran on WebGPU. All coverage assertions still apply in that mode.''')
s=s.replace('In this compact checkpoint the Weather widget reports unavailable, Calendar can appear blank','On this compact display the Weather and Calendar widgets can be blank or unavailable')
src.write_text(s)
