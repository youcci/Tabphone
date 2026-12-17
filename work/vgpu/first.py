from pathlib import Path
import shutil,re
d=Path('virtual-metal/vendor/reims/guest/kext/src')
todo=list(d.glob('*.hpp'))
while todo:
 for name in re.findall('#include "([^"]+)"',todo.pop().read_text()):
  f=Path('vgpu/upstream/guest/kext/src')/name
  if not (d/name).exists() and f.exists():
   shutil.copy(f,d)
   todo.append(d/name)
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('    let name = *ENTRIES.get(profile)', '''    // 0..4 are reconstructed backdrop fragments. Entry 4 is a guest vertex,
    // 5..9 are guest fragments bound to the Metal application's resources.
    let direct = profile >= 4;
    let entry = if profile >= 5 {profile - 5} else {profile};
    if profile > 8 {return Err("profile");}
    let name = *ENTRIES.get(entry)''').replace('        vertex,\n        layout,','        vertex,\n        direct,\n        layout,').replace('    vertex: bool,\n','    vertex: bool,\n    direct: bool,\n').replace('return Ok(if matches!(t.op, TexOp::Query(Query::Width)) {','''let width=matches!(t.op, TexOp::Query(Query::Width));
                return Ok(if self.direct {
                    if width {"textureDimensions(sourceTexture).x"} else {"textureDimensions(sourceTexture).y"}
                } else if width {''').replace('A::Fragment(Fragment::Discard) => return Ok("return vec4f(0)".into()),','A::Fragment(Fragment::Discard) => return Ok(if self.direct {"discard"}else{"return vec4f(0)"}.into()),').replace('translate(&[], 5)','translate(&[], 9)')
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text()
s=s[:s.index(')),profile)\n      .replaceAll')]+''')),profile+5);
'''+s[s.index('    const gpu=cmd.gpu;'):]
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text()
Path('app/metal-wire.mjs').write_text(s[s.index('// Decode'):s.index('export class')])
s=s[:s.index('// Decode')]+'''import {check,operations,view,u32,u64} from './metal-wire.mjs';

'''+s[s.index('export class'):]
s=re.sub(r"    this.log\('(?:RGFX control|Metal opcodes).*\n",'',s)
p.write_text(s)
for file in ['metal-render','metal-pipeline']:
 p=Path('app/'+file+'.mjs')
 p.write_text(p.read_text().replace("from './metal-commands.mjs'","from './metal-wire.mjs'"))
p=Path('app/virtual-metal.mjs')
p.write_text(p.read_text().replace('word(v,8,region);','''if(get(v,36)<1432)throw Error('Short capability record');
    const name=new TextEncoder().encode('Tabphone WebGPU');
    put(v,52,name.length);put(v,56,0);
    this.record.fill(0,1160,1480);this.record.set(name,1160);
    word(v,8,region);'''))
