from pathlib import Path
src=Path('relay/study.md')
s=src.read_text()
a=s.index('The largest delay is before the first matching guest message.')
b=s.index('After motion starts,',a)
t=Path('relay/waits.md').read_text()
assert len(t.splitlines())==6
s=s[:a]+"""A second two-cycle diagnostic build gave each type of wait its own function in the Chromium worker profiles. The percentages below use all samples during each phase, across four workers. The first phase ends at the first matching geometry message. The second runs from that message to the matching swap. The sample boundaries are approximate because the profiler started separately on each worker.

"""+t+"""
PROFILING_RESULT

"""+s[b:]
Path('relay/wait-report.md').write_text(s)
