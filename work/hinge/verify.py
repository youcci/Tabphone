from pathlib import Path
import base64
def parts(path):
 s=Path(path).read_bytes()
 tag=b'<script id="worker" type="text/plain">'
 before,data=s.split(tag)
 worker,after=data.split(b'</script>',1)
 return (before,after),base64.b64decode(worker,validate=True)
old,a=parts('stretch/swift.html')
new,b=parts('Tabphone.html')
assert old==new and a!=b
assert len(a)>5000 and len(b)>5000
print("Only the coordinator script changed. Identical single-core and threaded Wasm, core worker, display and UI.")
