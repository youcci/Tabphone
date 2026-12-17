from pathlib import Path
import sys,json
with open(sys.argv[1],"r+b") as f:
 h=json.loads(f.read(4096).rstrip(b'\0'));h['config'].update(cpus=1,epoch=1797270724)
 f.seek(0);f.write(json.dumps(h).encode().ljust(4096,b'\0'))
