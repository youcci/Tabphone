from pathlib import Path
src=Path('Vetro/web/node/blend.mjs')
s=src.read_text().replace('PACK=3,MASK=4;', 'PACK=3,MASK=4,MATRIX=5;').replace('    case SAMPLE: case MASK:if(n<=4096)return {input:n*20,output:n*4};','    case SAMPLE: case MASK:if(n<=4096)return {input:n*20,output:n*4};break;\n    case MATRIX:if(n<=128*128)return {input:40+n*8,output:n*12};')
src.write_text(s)
src=Path('app/blend.mjs')
s="""import {colorShader} from './color.mjs';
"""+src.read_text().replace('sizes,MASK,SAMPLE','sizes,MASK,SAMPLE,MATRIX')
s=s.replace('      if(this.closed)return;','''      // Keep the existing kernels usable if the optional matrix shader
      // is unavailable. A failed operation stays on the guest CPU.
      const color=d.createShaderModule({code:colorShader,label:'Core Image color matrix'});
      this.pipelines[MATRIX]=await d.createComputePipelineAsync({
        layout:'auto',compute:{module:color,entryPoint:'matrix'}
      }).catch(()=>null);
      if(this.closed)return;''',1)
s=s.replace('      const pair=new Uint8Array(slot,CONTROL,Math.max(dims.input,dims.output));','''      if(op===MATRIX&&!this.pipelines[MATRIX]){
        if(Atomics.compareExchange(control,0,REQUEST,0)===REQUEST)Atomics.notify(control,0);
        continue;
      }
      const pair=new Uint8Array(slot,CONTROL,Math.max(dims.input,dims.output));''')
s=s.replace('    const d=this.device, bytes=n*4;','    const d=this.device, bytes=sizes(op,n).output;')
src.write_text(s)
for file in ('display.mjs','ui.js'):
 src=Path('app')/file
 src.write_text(src.read_text().replace("'packs','masks'","'packs','masks','matrices'"))
