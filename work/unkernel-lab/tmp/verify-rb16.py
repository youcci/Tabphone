from pathlib import Path
from zipfile import ZipFile
from shutil import copytree
import sys
lab=Path.cwd()
top=lab/'tmp'/'verify-rb16'
with ZipFile('tmp/site-source.zip') as z:z.extractall(top)
root=top/'Tabphone'
dest=root/'unkernel-lab'
if not (dest/'vendor/js').is_dir():
    copytree('vendor/js',dest/'vendor/js',symlinks=True)
for rel in ['unkernel-lab/'+f for f in ['ikernel','ikernel-0.3.1','ikernel-0.3.1-fast-scalar','ikernel-0.3.1-fast-foreground-scalar','ikernel-0.3.1-fast-foreground-scalar-icons','engine-reasons.wasm','engine-reasons.wasm.sha256','engine-remap.wasm','engine-remap.wasm.sha256','engine-guard.wasm','engine-guard.wasm.sha256','engine-spare.wasm','engine-spare.wasm.sha256','engine-sched.wasm','engine-sched.wasm.sha256','engine-stack.wasm','engine-stack.wasm.sha256','engine-near.wasm','engine-near.wasm.sha256','engine-near-sched.wasm','engine-near-sched.wasm.sha256','engine-fold.wasm','engine-fold.wasm.sha256','engine-heat.wasm','engine-heat.wasm.sha256','engine-base262.wasm','engine-base262.wasm.sha256','engine-devices.wasm','engine-devices.wasm.sha256','engine-broadcast.wasm','engine-broadcast.wasm.sha256','engine-bstats.wasm','engine-bstats.wasm.sha256','engine-xlate.wasm','engine-xlate.wasm.sha256','engine-xstats.wasm','engine-xstats.wasm.sha256','engine-slide.wasm','engine-slide.wasm.sha256','engine-slidestats.wasm','engine-slidestats.wasm.sha256','engine-stats.wasm','engine-stats.wasm.sha256','engine-span.wasm','engine-span.wasm.sha256','engine-runs.wasm','engine-runs.wasm.sha256','engine-pairs.wasm','engine-pairs.wasm.sha256','engine-base.wasm','engine-base.wasm.sha256','kwbox','p0probe','android.wasm','foundation','astc/target','vendor/LICENSE','vendor/LICENSE-MIT','vendor/THIRD-PARTY.md']]+['Vetro/target','metal-bridge/target','virtual-metal/build','virtual-metal/device.igdv']:
    dst=root/rel
    if not dst.exists():dst.symlink_to(lab.parent/rel)
