from pathlib import Path
import sys
sys.argv=['report']
exec(Path('span/compare.py').read_text())
main=runs('mcut')
full=runs('fcut')
h='''| Sample | Clock | Home | Opening response | Closing response | Clock instructions | Home instructions | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
def samples(label,rows):
 return f'| {label}, all six | {table(rows)} |\n| {label}, first after each restore | {table(rows[::3])} |\n| {label}, four later trips | {table([r for i,r in enumerate(rows) if i%3])} |\n'
assert len(main)==len(full)==6
details=f"""### Checkpoint training on four cores

Workers used to discard any hot region starts that only they had compiled. In a separate instrumented session from the settled checkpoint, one save after three Clock round trips recorded 52,970 distinct region starts on the main core. The other three workers contributed 38,691 additional starts, bringing the total to 91,661. The 131,072-record limit excluded none of these. These counts describe the code still known to each JIT at shutdown. They exclude locations that were only present in the input checkpoint and were never compiled.

To isolate the effect of those records, a test harness constructed two local Files from the same saved Home Screen. Only the length field in the header and the trailing JIT hints differed. The guest RAM and both disk overlays were identical. Four fresh Chromium sessions used the same previous release of the emulator in the order main, all, all, main. Each ran three round trips with WebGPU enabled. The training session and the traces below are excluded from elapsed times.

{h}{samples('Main core',main)}{samples('All cores',full)}
The times are medians. The two instruction columns estimate work in millions from periodic samples across all cores. They vary with background activity and the position of the last sample. The frame counts require at least 60 FPS and gaps no greater than 25 ms, calculated before rounding. They cover the animation interval only. No interaction in this comparison met all three response, completion and frame requirements.

"""
Path('span/hints.md').write_text(details)
