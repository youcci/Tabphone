from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
directory=Path('tmp/source-4')
directory.mkdir(exist_ok=True)
with ZipFile('tmp/site-source.zip') as archive, ZipFile('tmp/site-4-source.zip','w',compression=ZIP_DEFLATED,compresslevel=7) as z:
 for entry in archive.infolist():
    rel=entry.filename.removeprefix('Tabphone/unkernel-lab/')
    data=archive.read(entry)
    if rel=='modules.mjs':
        data=Path('tmp/modules-baseline.mjs').read_bytes()
    if rel=='worker.mjs':
        data=data.replace(b',LAB_SHARE,LAB_WORDS)',b',LAB_SHARE)')
    if rel=='adapter.mjs':
        data=data.replace(b'mem.buffer instanceof ArrayBuffer ? compile(view) : compile(view.slice(),true)',b'compile(mem.buffer instanceof ArrayBuffer ? view : view.slice())')
    if rel=='server.mjs':
        data=data.replace(b"        LAB_WORDS:String(process.env.LAB_WORDS==='1'),\n",b'')
    if rel=='check-ui.mjs':
        data=data.replace(b",wordLookup:process.env.LAB_WORDS==='1'",b'')
    if rel=='test.mjs':
        data=data.split(b"\ntest('word lookups verify")[0]
    if rel=='check-lookup.mjs':continue
    if rel=='README.md':
        data=b'\n'.join(l for l in data.split(b'\n') if not l.startswith(b'- `LAB_WORDS=1`'))
    if entry.filename.startswith('Tabphone/unkernel-lab/') and '/' not in rel:
        (directory/rel).write_bytes(data)
    z.writestr(entry,data)
with ZipFile('tmp/site-4-source.zip') as z:
 assert z.testzip() is None
 for name in ['virtual-metal.mjs','metal-tests.mjs']:
    assert z.read('Tabphone/app/'+name)==Path('../app/'+name).read_bytes()
 print(len(z.namelist()),'files')
