from pathlib import Path
import struct,re,subprocess
d=Path('vector.metallib').read_bytes()
names=re.findall(b'NAME..([^\0]+)\0',d[:57750],re.S)
bc=[m.start() for m in re.finditer(b'\xde\xc0\x17\x0b',d)]
print(len(names),len(bc))
for i,(name,at) in enumerate(zip(names,bc)):
 name=name.decode()
 if not re.match(r'(Grid|Icon|GlyphWithNormalHalo|Polygon\w+|SolidRibbon|PatternedRibbon|Hillshade\w*)::',name):continue
 off,size=struct.unpack_from('<II',d,at+8)
 p=Path(name.split('::')[1]+'.ll')
 r=subprocess.run(['/opt/homebrew/opt/llvm/bin/llvm-dis','-o',str(p),'-'],input=d[at+off:at+off+size],capture_output=True)
 print(i,name,r.returncode,r.stderr[:90] if r.returncode else '')
