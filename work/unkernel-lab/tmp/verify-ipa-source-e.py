from pathlib import Path
from zipfile import ZipFile
from shutil import copytree
import sys
lab=Path.cwd()
top=lab/'tmp'/'verify-ipa-source-e'
with ZipFile('tmp/ipa-source.zip') as z:z.extractall(top)
root=top/'Tabphone'
dest=root/'unkernel-lab'
if not (dest/'vendor/js').is_dir():
    copytree('vendor/js',dest/'vendor/js',symlinks=True)
for rel in ['unkernel-lab/'+f for f in ['ikernel','ikernel-0.3.1','ikernel-0.3.1-fast-scalar','ikernel-0.3.1-fast-foreground-scalar','engine-fold.wasm','engine-fold.wasm.sha256','engine-near.wasm','engine-near.wasm.sha256','kwbox','p0probe','android.wasm','foundation','astc/target','vendor/LICENSE','vendor/LICENSE-MIT','vendor/THIRD-PARTY.md']]+['Vetro/target','metal-bridge/target','virtual-metal/build','virtual-metal/device.igdv']:
    dst=root/rel
    if not dst.exists():dst.symlink_to(lab.parent/rel)
