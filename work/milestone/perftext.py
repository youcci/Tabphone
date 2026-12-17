from pathlib import Path
src=Path('milestone/evaluation.md').read_text()
result="""The isolated kernel-mode test checks a sequence of eight paired integer stores, four vector loads, four vector stores and eight paired integer loads. It verifies all 16 output registers both within one page and with the loads or stores crossing a page boundary. On this Mac the median time per 65,536 iterations was 2.7 ms before pair grouping and 1.1 ms with grouping. The measurements used eight timed samples per build. This loop covers just one portion of the emulated workload.

LIVE_RESULTS

The earlier build had medians of 21.518 s for Clock and 25.406 s for Home in separate tests. Host load varied substantially during this work. A separate compilation on the Mac was active during part of testing. The measurements do not establish an end-to-end speedup or a sustained frame rate. A separate trial of a scheduler that slowed other virtual cores took 47.5 s to return Home, so that policy is excluded."""
Path('milestone/measured.md').write_text(src.replace('TIMINGS',result))
p=Path('milestone/cpu.md');s=p.read_text()
if 'paired loads' not in s:s+='''Groups of three or more consecutive fixed-offset ARM64 paired loads or stores can share a page lookup. The generated code checks alignment, a translation valid for the access and the complete byte range before issuing individual transfers in order. The base must stay unchanged. A page crossing, write watch or cache miss uses the original instruction paths with precise fault addresses and step counts.

'''
p.write_text(s)
