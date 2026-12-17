from pathlib import Path
import hashlib,zipfile, json
from subprocess import check_output
src=Path('tmp/vis-color')
names=set(Path('tmp/vis-color-files.txt').read_text().splitlines())
assert {p.name for p in src.iterdir()}==names
assert len(names)==14 and not any('.img' in n for n in names)
out=Path('../../outputs')
z=out/'Tabphone-website-color.zip'
with zipfile.ZipFile(z,'w',zipfile.ZIP_DEFLATED,compresslevel=7) as f:
 for name in sorted(names):
  assert (src/name).is_file() and not (src/name).is_symlink()
  f.write(src/name,name)
with zipfile.ZipFile(z) as f:
 assert f.testzip() is None
 for name in names:
  assert f.read(name)==(src/name).read_bytes()==(Path('tmp/verify-sequence1/Tabphone/visitor')/name).read_bytes()
print(z.name,z.stat().st_size,hashlib.sha256(z.read_bytes()).hexdigest())
