from pathlib import Path
import difflib
app=Path('app/check-arm64.mjs')
a=app.read_text()
new=a.replace('    // Four trips through a vector fill.',Path('pathentry/letters.mjs').read_text()+'    // Four trips through a vector fill.')
assert a!=new
paths=[Path('Vetro/crates/vetro-jit/src/translate.rs'),Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')]
s=''
for file in paths+[app]:
 before=file.read_text()
 after=new if file==app else (Path('smooth/lab')/file).read_text()
 assert 'vetro_observed' not in after
 assert 'inc(&mut self.f,0' not in after
 s+=''.join(difflib.unified_diff(before.splitlines(True),after.splitlines(True),'a/'+str(file),'b/'+str(file)))
Path('pathentry/indexed-lookup.patch').write_text(s)
