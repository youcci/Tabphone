from pathlib import Path
import subprocess as sp
app=Path('app')
folder=Path('relay-app')
folder.mkdir(exist_ok=True)
for path in app.iterdir():
 if path.is_file():(folder/path.name).write_bytes(path.read_bytes())
src=(app/'worker.mjs').read_text()
for name,threshold,batch in [('early',40,24),('small',96,8),('selective',192,24)]:
 s=src.replace('threshold:96,batch:24',f'threshold:{threshold},batch:{batch}')
 assert s!=src
 (folder/'worker.mjs').write_text(s)
 sp.run(['node',str(folder/'build.mjs'),'../stretch/relay'+name+'.html'],check=True)
