from pathlib import Path
src=Path('README.md')
s=src.read_text().replace('The app timings use the first matching guest frame painted on the canvas.', '''A separate out-and-back drag produced 30 pointer events per build. The median time from the browser posting an input message to its receipt in the emulator worker fell from 30.84 ms to 0.31 ms. This measures a single part of the input path. It excludes guest input processing, rendering and presentation.

The app timings use the first matching guest frame painted on the canvas.''')
s=s.replace('The Vetro directory contains', '''Set `DRAG=1` for the separate pointer handoff test. It sends a continuous drag below the icon grid, then prints the event count and median. Use a fresh loopback URL for each run.

The Vetro directory contains''')
s=s.replace('four-core Chromium test, with no other iOS browser guest running during the measurement', 'four-core Chromium test with a single active guest')
src.write_text(s)
