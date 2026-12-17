from pathlib import Path
from zipfile import ZipFile
from shutil import copytree
import sys
lab=Path.cwd()
top=lab/'tmp'/'verify4'
with ZipFile('tmp/site-4-source.zip') as z:z.extractall(top)
root=top/'Tabphone'
dest=root/'unkernel-lab'
if not (dest/'vendor/js').is_dir():
    copytree('vendor/js',dest/'vendor/js',symlinks=True)
for rel in ['unkernel-lab/'+f for f in ['ikernel','ikernel-0.3.1','ikernel-0.3.1-fast-scalar','kwbox','p0probe','android.wasm','foundation','astc/target','vendor/LICENSE','vendor/LICENSE-MIT','vendor/THIRD-PARTY.md']]+['Vetro/target','metal-bridge/target','virtual-metal/build','virtual-metal/device.igdv']:
    dst=root/rel
    if not dst.exists():dst.symlink_to(lab.parent/rel)
