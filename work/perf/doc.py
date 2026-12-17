from pathlib import Path
src=Path('README.md')
if not Path('perf/oldreadme.md').exists(): Path('perf/oldreadme.md').write_text(src.read_text())
s=Path('perf/oldreadme.md').read_text()
s=s.replace('Responses can take several minutes. Give the guest time to process one action before repeating it.', 'Allow time for iOS to respond before repeating a gesture. App switches can still take tens of seconds, sometimes minutes.')
s=s.replace('5. **Pause**', '5. To speed up future starts, open an app that you use, return Home, wait for the icons to settle and save a new checkpoint. If you have just mounted a fresh system, let background services finish as much work as possible.\n6. **Pause**')
s=s.replace('The display service uses guest-local port 27042.', '''### Interactive performance

The isolated page signals a pending pointer or key event in shared memory. The emulator worker checks that signal between short execution runs. It sends the first packet immediately when the panel is ready. Continued touches use smaller runs, with packet spacing in guest time to preserve the shape of the stroke. The panel assembler copies each received slice from Wasm into its final frame buffer. Guest CPU time still governs when a new frame arrives.

The parallel JIT translates common scalar ARM64 atomic operations to Wasm atomics for aligned, permission-checked RAM. Other accesses fall back to the CPU interpreter. A range index restricts code cache scans on translation invalidations. The kernel copy path refreshes cached user address translations on the first successful access under a new table base. The multi-core JIT shares a 288 MiB code budget. The browser also needs memory for compiled code and guest data.

New checkpoints can carry a bounded list of hot guest instruction addresses and translation flags. The cores use these hints to compile frequently used code on the first call after restore. They read and translate the instructions again from the restored guest. Older Tabphone checkpoints work with this build. Use this version for new saves, as older readers may reject the additional data.

The display service uses guest-local port 27042.''')
s=s.replace('The kernel copy path refreshes cached user address translations on the first successful access under a new table base. ', 'SYNC_DESCRIPTION')
s=s.replace('## Measurements and limitations', '## Measurements and limitations\n\nRESULTS\n\n### Previous boot tests')
s=s.replace('The Vetro directory contains', '''To reproduce the interactive benchmark on the tested compact Home Screen, check first that Clock is at 60% of the width and 42% of the height. The test taps there, looks for the dark World Clock view, waits four seconds and sends Swipe up. It identifies frame candidates by pixel colors specific to this layout. A different app, wallpaper, icon position, appearance or system version can invalidate the result. Inspect the screen separately when adapting the test. The timer for the worker message is independent of the framebuffer measurements. The test does not save guest images or a checkpoint.

```sh
node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

The Vetro directory contains''')
Path('perf/newreadme.md').write_text(s)
