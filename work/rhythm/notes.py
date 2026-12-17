from pathlib import Path
p=Path('rhythm/times.py')
s=p.read_text().replace('43 native JIT tests and 28 JavaScript tests','43 native JIT tests and 29 JavaScript tests').replace('Immediately before run B, the previous release ran', 'In a separate control session on this Mac, the previous release ran')
s=s.replace('The median estimated work for the six timed actions', '''A diagnostic run before the final presentation change logged instruction counts at input, at the first and last matched layer commands and at the final swap. Across three Clock round trips the worker executed 279–369 million instructions before the first opening command and 248–257 million before the first closing command. No compute shader finished in either initial interval. After the last opening command the guest executed another 1.52–2.30 billion instructions before the Clock surface was ready. This separates two different opportunities for improvement. The first is CPU execution and synchronization before a layer can move. The second is translating more of the drawing that produces the app's own image.

The median estimated work for the six timed actions''')
s=s.replace('The highest priorities are work in backboardd and SpringBoard before the first matching layer and software compositing until the next live app frame. The timing check in `app/measure.mjs` measures both delays separately.', 'The timing check in `app/measure.mjs` reports the delay before visible motion and the wait after the last animated frame separately.')
s=s.replace('were {m[0][1]:.1f} FPS opening','were {m[0][1]:.2f} FPS opening').replace('and {m[1][1]:.1f} FPS closing','and {m[1][1]:.2f} FPS closing')
p.write_text(s)
p=Path('rhythm/head.md')
s=p.read_text().replace('Position, window size, clipping, opacity, background and radius can each finish independently. A new mask value leaves the current window trajectory intact.', 'Position, window size, clipping, opacity, background and radius each track their own interval and velocity. Mask packets arriving between two scale updates leave the timing of the scale interpolation intact. A spring settles over at most 1.18 seconds, with about half the distance covered in the first 200 ms. New geometry can retarget it immediately. Guest frames are never held until a spring finishes.')
s=s.replace('The bridge does not replace the guest\'s own software compositing work.', 'The guest still performs the remaining software compositing work.')
s=s.replace('For vImage and QuartzCore sampling, workers use', 'For vImage and QuartzCore sampling, workers use')
p.write_text(s)
