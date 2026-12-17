from pathlib import Path
src=Path('README.md')
s=Path('hinge/previous.md').read_text()
s=s.replace('**Performance.** In three timed round trips from the settled checkpoint,','**Performance.** In three timed round trips before the latest Swipe Home fix,')
s=s.replace('At most two updates can span a release, each requiring recent motion.', 'The first matching pair of release endpoints permits a fresh swap even if an earlier swap interrupted the drag. At most two updates can span a release, each requiring recent motion. A late removal of the window scale after an intermediate swap clears the early model so it cannot restart the drag.')
i=s.index('A fresh desktop Chromium session on this Mac ran three Clock')
s=s[:i]+'''The current build fixes two interruptions during Swipe Home. A saved trace showed a second release returning the Home scale from 0.9976 to 0.88 after an intermediate swap. A regression test reproduces this reversal with a delayed scale removal. A separate test checks that new release geometry can cross a swap after the earlier drag already crossed one.

The two new tests failed before the fix. All 32 JavaScript tests passed after it, including the large disk overlay. A Chromium WebGPU test fed the matcher a sequence of motion and surface updates, checked three intermediate draws, verified that the background target remained at 0.9976 after detachment, and confirmed that the final swap ended the animation. This test uses generated surfaces. The full guest has not been timed again since this fix. The measurements and screen captures below are from the preceding build with identical CPU and GPU code.

### Last full guest timings

'''+s[i:]
s=s.replace('The release passed 420 Rust library and system tests, 44 native JIT tests and 30 JavaScript tests including the large disk overlay.', 'The timed build passed 420 Rust library and system tests, 44 native JIT tests and 30 JavaScript tests including the large disk overlay.')
src.write_text(s)
s=Path('sprint/ship.sh').read_text()
a=s.index('cmp stretch/swift')
b=s.index('node app/build.mjs',a)
s=s[:a]+'''cmp stretch/hinge.html Tabphone.html
grep -q 'pass 32' hinge/units.log
grep -q 'fail 0' hinge/units.log
grep -q 'drag and release swaps, delayed detach' hinge/display.log
python3 hinge/verify.py
'''+s[b:]
Path('hinge/ship.sh').write_text(s)
