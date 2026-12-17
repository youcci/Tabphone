from pathlib import Path
src=Path('README.md')
s=Path('perf/newreadme.md').read_text().replace('SYNC_DESCRIPTION','')
s=s.replace("The launcher also recognizes `Tabphone.tps` beside the HTML or in this workspace's private `../work/checkpoints/` directory.","The launcher looks for a private `Tabphone.tps` beside the HTML first. In this workspace it then checks `../work/checkpoints/Interactive.tps` (the warmed Home Screen) and finally the original `../work/checkpoints/Tabphone.tps`. The shortcut is called `Tabphone.tps` in all three cases.")
s=s.replace('RESULTS','''The interactive build is still much slower than a physical phone. These are elapsed times from a local four-core Chromium test, with no other iOS browser guest running during the measurement. Each build started in a fresh browser from the same saved Home Screen. Clock had previously been opened and sent to the background. The original build used a copy with the new translation hints removed. The saved machine bytes and disk pages were verified identical.

| Event | Earlier build | Interactive build |
| --- | ---: | ---: |
| Restore to first Home frame | 5.1 s | 5.3 s |
| Tap to readable World Clock | 35.2 s | 26.5 s |
| Swipe up to Home grid | 44.6 s | 24.9 s |

The app timings use the first matching guest frame painted on the canvas. Clock's black or white launch screen does not count. The Home frame is the point at which the app grid is visible again. Browser scheduling, guest load and JIT warmup can change these times considerably. These measurements are individual runs. The guest still has to execute billions of ARM instructions, handle virtual memory and draw the screen in software.

A separate run of the earlier build from the original Home checkpoint took 104 seconds to display World Clock. Opening an app before saving the new checkpoint can improve its next launch. Other apps can take longer or fail to launch. A checkpoint keeps the state of all apps at the time of saving. The base system files are unchanged.''')
s=s.replace('JIT shares a 288 MiB code budget','JIT divides a 288 MiB code budget among the cores')
s=s.replace('Changes include large-disk offsets on wasm32, LSE atomics,', 'Changes include large-disk offsets on wasm32, scalar LSE atomics in the parallel JIT, jump cache indexing, translation hints, prioritized input handling,')
src.write_text(s)
