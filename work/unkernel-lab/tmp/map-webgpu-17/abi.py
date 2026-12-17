import re,sys
from pathlib import Path
for pat in sys.argv[1:]:
 for p in sorted(Path('.').glob(pat+'*.ll')):
  s=p.read_text()
  if 'masked' in str(p) or 'S2' in str(p):continue
  def f(line):
   n=re.search('!"air.arg_name", !"([^"]+)',line)
   if not n:return ''
   n=n.group(1)
   t=re.search('!"air.arg_type_name", !"([^"]+)',line)
   role=re.search('!"air.(buffer|vertex_input|texture|sampler|fragment_input|vertex_output|position|render_target)"',line)
   if not role or role[1] in ('position','vertex_output','fragment_input'):return ''
   slot=re.search('!"air.location_index", i32 (\\d+)',line)
   sz=re.search('!"air.buffer_size", i32 (\\d+)',line)
   return role[1][0]+(slot[1] if slot else '?')+':'+n+('['+sz[1]+']' if sz else ':'+t[1] if role[1]=='vertex_input' else '')
  print(p.stem,' '.join(filter(None,[f(l) for l in s.splitlines() if l.startswith('!')])))
