from pathlib import Path
import base64,re
def get(path):
 s=Path(path).read_bytes()
 return {k:base64.b64decode(blob,validate=True) for k,blob in re.findall(b'<script id="(.*?)" type="text/plain">([a-zA-Z0-9+/=]+)</script>',s)}
a=get('stretch/asid.html')
b=get('stretch/steady.html')
print(list(a))
assert len(a)==4 and b.keys()==a.keys()
assert all(a[k]==b[k] for k in a if k!=b'worker')
assert a[b'worker']!=b[b'worker']
assert Path('hinge/candidate.wasm').read_bytes() in a.values()
assert all(b'vetro_observed' not in v for v in b.values())
