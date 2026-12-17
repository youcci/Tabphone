from pathlib import Path
src=Path('README.md')
s=src.read_text().replace('5.1 s | 5.1 s |','5.1 s | 5.1–5.3 s |').replace('35.2 s | 26.5 s |','35.2 s | 26.2–26.5 s |').replace('44.6 s | 24.9 s |','44.6 s | 24.9–33.1 s |')
s=s.replace('These measurements are individual runs.', 'The earlier column shows one run. The interactive column shows the range over two runs. Background CPU load was not controlled.')
s=s.replace('A separate run of the earlier build from the original Home checkpoint took 104 seconds to display World Clock.', 'Using the original Home checkpoint, with Clock unopened, the same full-brightness World Clock frame took 104 seconds in the earlier build and 76 seconds in the interactive build. The earlier test overlapped other benchmark work, so these two values only illustrate first-launch cost.')
s=s.replace('A separate out-and-back drag produced', 'A separate out-and-back drag produced')
src.write_text(s)
