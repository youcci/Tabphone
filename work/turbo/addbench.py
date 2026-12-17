from pathlib import Path
import subprocess
p=Path('README.md')
s=p.read_text()
a=s.index('### Earlier direct graphics measurements')
s=s[:a]+'''### ARM64 JIT comparison

Each pair ran the previous direct graphics build first and this JIT build second, one at a time in fresh Chromium processes on the same Apple Silicon Mac. Both restored the same four-core Home Screen checkpoint at 640 × 1384. Clock had run before the save. The timer stops at the first matching guest frame after WebGPU queue completion. It excludes the four-second hold before the swipe. Each run required a live SwapEnd surface, both vImage command types, unchanged input modification times and only the initial local page request.

| Pair | Previous Clock | Previous Home | New Clock | New Home |
| --- | ---: | ---: | ---: | ---: |
'''+ '\n'.join(subprocess.check_output(['python3','turbo/table.py'],text=True).splitlines()[:4])+'''

RESULTS

The isolated ARM64 test changes TTBR0 between groups of 16 stores and loads. It retires 16,000,005 guest instructions in the single-core browser engine and checks the final PC, loop counter, values and sum. In a paired run, both versions returned the correct values. Each type of slow memory callback fell from 2,559,985 to 160,000. Median elapsed time per two million instructions over seven timed samples fell from 22.0 to 5.5 ms. This measures a tight copy loop. Real launches also involve many other guest services, scheduling and software rendering.

'''+s[a:]
p.write_text(s)
