from pathlib import Path
import base64,re
def get(path):
 s=Path(path).read_bytes()
 return {k:base64.b64decode(blob,validate=True) for k,blob in re.findall(b'<script id="(.*?)" type="text/plain">([a-zA-Z0-9+/=]+)</script>',s)}
a=get('stretch/relay.html')
b=get('stretch/folio.html')
print(list(a))
assert len(a)==4 and b.keys()==a.keys()
for f in ['vetro_wasm','vetro_wasm_threads']:
 previous=Path('span/release/'+f+'.wasm').read_bytes()
 current=Path('cadence2/release/'+f+'.wasm').read_bytes()
 assert previous in a.values() and current in b.values() and previous!=current
 assert Path('Vetro/target/wasm32-unknown-unknown/release/'+f+'.wasm').read_bytes()==current
assert all(b'vetro_observed' not in v and b'vetro_training' not in v and b'vetro_region_compare' not in v for v in b.values())
assert sum(a[k]==b[k]for k in a)==2
