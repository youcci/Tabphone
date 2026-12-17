from pathlib import Path
import json,sys,subprocess
dest=Path("perf/"+sys.argv[2]+".tps")
assert not dest.exists()
subprocess.run(["cp","-c","perf/"+sys.argv[1]+".tps",str(dest)],check=True)
with dest.open('r+b') as out:
 d=json.loads(out.read(4096).strip(b'\x00'))
 print(d)
 n=d.pop('hints',0)
 out.truncate(dest.stat().st_size-n)
 out.seek(0)
 out.write(json.dumps(d,separators=(',',':')).encode().ljust(4096,b'\0'))
