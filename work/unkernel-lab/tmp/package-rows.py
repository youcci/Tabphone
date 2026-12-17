from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import subprocess
here=Path.cwd()
out=here.parent.parent/'outputs'
source=out/'Tabphone-rows-source.zip'
def archived(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError(path)
    z.write(path,'Tabphone/'+str(path.relative_to(here.parent)))
with ZipFile(out/'Tabphone-source.zip') as original, ZipFile(source,'w',compression=ZIP_DEFLATED,compresslevel=7) as z:
    for entry in original.infolist():
        data=original.read(entry)
        if entry.filename in ('Tabphone/app/metal-commands.mjs','Tabphone/app/guest-metal.mjs','Tabphone/app/metal-pipeline.mjs','Tabphone/app/metal-view.mjs','Tabphone/app/metal-render.mjs','Tabphone/app/metal-xr.mjs','Tabphone/virtual-metal/link.c'):
            data=(here.parent/Path(entry.filename).relative_to('Tabphone')).read_bytes()
        if entry.filename=='Tabphone/README.md':
            data=b'## Carryseed on unkernel\n\nSee [the lab guide](unkernel-lab/README.md) for the browser comparison and experimental system boot. Run the existing build.sh first and then bash unkernel-lab/prepare.sh. The rest of this document describes the original Vetro release.\n\n'+data
        z.writestr(entry,data)
    for name in ['README.md','index.html','prepare.sh','build-ikernel.sh','fp16.inc','fp/Cargo.toml','fp/Cargo.lock','fp/fp.rs','benchmark.mjs','client.mjs','check-ui.mjs','server.mjs','session.mjs','test.mjs','ui.mjs','validate.mjs','worker.mjs','grid-check.mjs','clock-test.mjs','input.mjs','check-captures.mjs','jit-tuning.mjs','fast-build.py','cache-fast.inc','cache-test.cpp','profile.mjs','sampler.mjs','adapter.mjs','checkpoint.mjs','check-site.mjs','diagnostics.mjs','disks.mjs','mailbox.mjs','modules.mjs','priority.inc','scalar.S','scalar.inc','build-rows.sh','check-rows.mjs','rows.mjs','static-test.mjs','fp-run-test.cpp','astc.mjs','astc/Cargo.toml','astc/Cargo.lock','astc/decode.rs','astc/build.sh','astc/LICENSE','astc/NOTICE','check-astc.mjs','trap-samples.inc','readbacks.mjs','report.mjs','site.mjs']:
        archived(here/name)
    repo=here.parent/'carryseed'
    assert subprocess.check_output(['git','-C',repo,'rev-parse','HEAD']).strip()==b'8b8d85cc14b2945a4c31f4242dc5f273a97dbe22'
    files=subprocess.check_output(['git','-C',repo,'ls-files','kernel','CMakeLists.txt','LICENSE','spikes/p0probe.c','tests/guest/foundation.m']).decode().splitlines()
    for name in files: archived(repo/name)
    z.write(out/'Open Tabphone Lab.command','Tabphone/Open Tabphone Lab.command')
    z.write(out/'Open Tabphone ARM64 Lab.command','Tabphone/Open Tabphone ARM64 Lab.command')
    z.write(out/'Open Tabphone Glass Lab.command','Tabphone/Open Tabphone Glass Lab.command')
with ZipFile(source) as z:
    assert z.testzip()==None
    assert len(set(z.namelist()))==len(z.namelist())
    assert not any(n.endswith(('.img','.tps','.wasm','.tar','.log','.png')) or '/inputs/' in n for n in z.namelist())
    print(source.name, len(z.namelist()),'files',source.stat().st_size,'bytes')
