from pathlib import Path
import shutil
def edit(path,changes):
 p=Path(path);b=Path('rhythm')/(path.replace('/','_')+'.bak')
 if not b.exists():shutil.copyfile(p,b)
 s=b.read_text()
 for old,new in changes:
  assert old in s,old
  s=s.replace(old,new)
 p.write_text(s)
edit('Vetro/web/node/blend.mjs',[
('MATRIX=5;', 'MATRIX=5,TINT=6;\nexport const disabledBit=op=>op===MATRIX?1:op===TINT?2:0;'),
('    case MATRIX:', '    case TINT:if(n<=4096)return {input:80+n*4,output:n*8}; break;\n    case MATRIX:'),
('op===MATRIX&&Atomics.load(control,3)', 'disabledBit(op)&Atomics.load(control,3)')])
edit('app/blend.mjs',[
("import {colorShader}", "import {tintShader} from './tint.mjs';\nexport {tintShader};\nimport {colorShader}"),
('MASK,SAMPLE,MATRIX}', 'MASK,SAMPLE,MATRIX,TINT,disabledBit}'),
('      if(this.closed)return;\n      for(const channel', '''      const tint=d.createShaderModule({code:tintShader,label:'QuartzCore BGRA8 color transform'});
      this.pipelines[TINT]=await d.createComputePipelineAsync({
        layout:'auto',compute:{module:tint,entryPoint:'tint'}
      }).catch(()=>null);
      if(this.closed)return;
      for(const channel'''),
('if(op===MATRIX&&!this.pipelines[MATRIX])','if(disabledBit(op)&&!this.pipelines[op])'),
('Atomics.store(control,3,1);','Atomics.or(control,3,disabledBit(op));')])
edit('app/ui.js',[("'masks','matrices'","'masks','matrices','tints'")])
edit('app/display.mjs',[("'masks','matrices'","'masks','matrices','tints'")])
edit('app/tests.mjs',[
('MASK,PACK,MATRIX}', 'MASK,PACK,MATRIX,TINT}'),
('MASK,PACK,MATRIX]', 'MASK,PACK,MATRIX,TINT]'),
('op===MASK?4096','op===MASK||op===TINT?4096'),
('if(max===4096)', 'if(op===TINT){assert.equal(input,80+4*max);assert.equal(output,8*max);}\n    else if(max===4096)'),
('  assert.equal(run(0,128,MATRIX),0);','''  assert.equal(run(0,128,MATRIX),0);
  Atomics.store(control,3,2);
  assert.equal(run(0,128,TINT),0);
  assert.equal(run(0,4097,TINT),0);''')])
