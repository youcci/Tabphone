from pathlib import Path
import re,sys
data=Path('milestone/confirmed.log').read_text()
clock,home=[float(x) for x in re.findall('frame candidate after ([0-9.]+) s',data)]
openfps,homefps=[float(x) for x in re.findall(r'fps: ([\d.]+)',data)]
gaps=[float(x) for x in re.findall(r'maxGapMs: ([\d.]+)',data)]
measure=f"""The following measurements used the release HTML. The animation rates count different hashes of a downsampled canvas from the first to the last GPU-completed layer draw during the interaction. They can include long pauses between stages of a gesture. They exclude the wait for the first layer update and for the final guest frame. They are neither guest FPS nor a measurement of every frame reaching the physical display. Readbacks introduce overhead.

| Run | Reopen Clock | Return Home | Opening layers | Closing layers |
| --- | ---: | ---: | ---: | ---: |
| Screen capture | 23.531 s | 39.103 s | 47.6 FPS | 9.3 FPS |
| Launcher check | {clock:.3f} s | {home:.3f} s | {openfps:.1f} FPS | {homefps:.1f} FPS |

For the first run, motion began 11.69 seconds after the tap and 3.82 seconds after Swipe up. The compositor showed 123 distinct opening frames over 2.56 seconds. During the return it showed 149 over 15.90 seconds, with a gap of 11.73 seconds. The finished guest display arrived about 19.4 seconds after the last of those frames. Median SwapEnd transport and presentation took 2.58 ms. In the launcher check the longest measured gaps during opening and closing were {gaps[0]/1000:.2f} and {gaps[1]/1000:.2f} seconds. The targets of under 10 seconds per interaction and 15 FPS in both directions have not been reached together.

The build passed 412 Rust tests and 20 component tests. In Chromium, the launch and return checks classify the new guest surfaces independently of the layer pass. The test checks input-file timestamps and restricts page traffic to the loopback document. The display tests also cover the transition to Canvas on device loss, cancelling motion on a swap and reduced motion."""
Path('milestone/evaluation.md').write_text(Path('milestone/measured.md').read_text().replace('LIVE_RESULTS',measure))
