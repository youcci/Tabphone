from pathlib import Path
src=Path('vgpu/build-driver.sh').read_text()
s='''#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Adapted from Carryseed scripts/build-gpu.sh. Xcode + LLVM/lld, build only.
set -eu
cd "$(dirname "$0")"
mkdir -p build
RVG=vendor/reims
GPU_OUT=$(mktemp -d "build/work.XXXXXX")
'''+src[src.index('export CLANG'):src.index('    # The watch')].replace('$REPO/gpu/bundle/compat','vendor/compat')+'''
}
build_bundle
'''+Path('vgpu/pack.sh').read_text().splitlines()[1].replace('/opt/homebrew/opt/llvm/bin/clang','"${LINUX_CLANG:-/opt/homebrew/opt/llvm/bin/clang}"').replace('virtual-metal/link.c','link.c').replace('vgpu/build/metal-link','"$GPU_OUT/metal-link"')+'''
dest=$GPU_OUT
'''+ '\n'.join(Path('vgpu/payload.sh').read_text().splitlines()[3:5]).replace('virtual-metal/probe.m','probe.m')+'''
python3 - "$GPU_OUT" <<'PYTHON'
import pathlib, sys, tarfile
base=pathlib.Path(sys.argv[1])
with tarfile.open('build/device.tar','w',format=tarfile.USTAR_FORMAT) as tar:
    for f in sorted([base/'metal-link',base/'metalprobe',*(base/'bundle/reims-graphics.bundle').rglob('*')]):
        if not f.is_file(): continue
        item=tarfile.TarInfo(f.relative_to(base).as_posix())
        item.mode=0o755 if f.name in ['metal-link','metalprobe','reims-graphics'] else 0o644
        item.size=f.stat().st_size
        with f.open('rb') as data: tar.addfile(item,data)
PYTHON
'''
p=Path('virtual-metal/build-guest.sh')
p.write_text(s)
p.chmod(0o755)
p=Path('build.sh')
p.write_text(p.read_text().replace('node --test','bash virtual-metal/build-guest.sh\nnode --test'))
p=Path('make-source.sh')
p.write_text(p.read_text().replace('cp -R app/.','mkdir -p "$dest/virtual-metal"\ncp -R virtual-metal/{vendor,COPYING,NOTICE.md,link.c,probe.m,device.igdv,build-guest.sh} "$dest/virtual-metal/"\ncp -R app/.'))
