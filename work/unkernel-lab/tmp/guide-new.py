from pathlib import Path
out=Path('../../outputs')
guide=out/'Tabphone-browser-preview.md'
s=guide.read_text()
a=s.index('The current 12.2')
b=s.index('| Browser |',a)
s=s[:a]+'''The current archive is 12,197,413 bytes with SHA-256 `c1f4c607b316eed70f1762b75ef51f88958eb22d1d82ec55d5d2a4cfc79db0b1`. Its 17 runtime files matched the source build byte for byte with the prepared binaries. The archive also contains hosting headers and component notices. [Both browser checks](Tabphone-preview-checks.txt) passed 18 guest glass readbacks and connected to the display. They used Chromium 160 on ARM64 and [Chrome 159 under x86-64 translation](Tabphone-preview-renderer.txt) on the same M4 Max Mac with 64 GB of RAM. Both browsers made only local GET requests. Neither changed the input file sizes or modification times. A physical x86 PC remains untested.

The updated preview writes an eight-byte padding record when the Metal completion queue wraps with exactly eight bytes remaining. The previous writer sometimes left that space empty. Carryseed could then wait indefinitely for a valid header. A new test fails against the old package at byte 248 of a 256-byte queue and passes at every legal alignment with this version. This resolves a reproducible display stall. The separate historical QuartzCore process exit has no conclusive diagnosis.

## Earlier website tests

The previous archive used the same 11 binary assets with earlier JavaScript and page files. [Both backends](Tabphone-static-comparison.png) passed the same 18 checks. Full system tests displayed translated QuartzCore glass, opened Clock, switched to Stopwatch and returned to the Home grid.

'''+s[b:]
guide.write_text(s)
