from pathlib import Path
s=Path('milestone/variant.py').read_text().replace('../perf/', '../stretch/').replace('now>self.probed+5500','now>self.probed+1000')
s=s.replace("folder=Path('ms-app')","folder=Path('stretch-app')")
exec(s)
