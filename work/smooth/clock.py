from pathlib import Path
import subprocess as sp
s=Path('app/worker.mjs').read_text()
assert s.count('cpus===1?16:4')==1
for n in [1,2,8]:
 p=Path('smooth/clock/app/worker.mjs')
 p.write_text(s.replace('cpus===1?16:4',f'cpus===1?16:{n}'))
 sp.run(['node','smooth/clock/app/build.mjs',f'../../../stretch/hz{n}.html'],check=True)
