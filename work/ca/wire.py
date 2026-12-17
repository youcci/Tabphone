from pathlib import Path
p=Path('Vetro/web/node/blend.mjs')
s=Path('ca/prev/node-blend.mjs').read_text().replace('LUMA_TABLE=9;', '''LUMA_TABLE=9;
// A single bounded enum, with no guest address, output or readback.
export const MATERIAL=10;''').replace('    case OVER: case PACK:', '    case MATERIAL:if(n===1)return {input:4,output:0}; break;\n    case OVER: case PACK:')
p.write_text(s)
p=Path('app/blend.mjs')
s=Path('ca/prev/app/blend.mjs').read_text().replace('LUMA_TABLE,disabledBit','LUMA_TABLE,MATERIAL,disabledBit')
s=s.replace('constructor(device,slots,onComplete){','constructor(device,slots,onComplete,onMaterial){\n    this.onMaterial=onMaterial;').replace("      if(disabledBit(op)&&!this.pipelines[op]){", """      if(op===MATERIAL){
        // Submit while the requesting ARM core is still at the renderer
        // decision. An optional effect must never strand a waiting core.
        const kind=new DataView(slot,CONTROL,4).getUint32(0,true);
        try{
          if(kind>=1&&kind<=5)this.onMaterial?.(kind);
        }catch(error){console.warn('Material skipped',error.message);}
        if(Atomics.compareExchange(control,0,REQUEST,DONE)===REQUEST)Atomics.notify(control,0);
        continue;
      }
      if(disabledBit(op)&&!this.pipelines[op]){""")
p.write_text(s)
p=Path('app/display.mjs')
s=Path('ca/prev/app/display.mjs').read_text()
s=s.replace('    });\n    await this.blends.start();','''    },kind=>{
      if(!this.glassEnabled||!this.glass||!this.ctx||this.closed)return;
      const source=this.layers?.current||this.pendingSurface?null:this.texture;
      this.glass.command(kind,source);
      c.dataset.materialRequests=this.glass.requests;
      c.dataset.materialKinds=this.glass.kinds;
      c.dataset.prepared=this.glass.prepared;
    });
    await this.blends.start();''')
s=s.replace('          this.canvas.dataset.captured=this.glass.capture.fresh;', '''          this.canvas.dataset.captured=this.glass.capture.fresh;
          this.canvas.dataset.earlyBackdrop=+this.glass.early;
          this.canvas.dataset.materialShapes=this.glass.shaped;''')
s=s.replace('    this.glass?.capture.reset();','''    this.glass?.reset();
    for(const key of ['materialRequests','materialKinds','prepared','earlyBackdrop','materialShapes'])
      delete this.canvas.dataset[key];''')
s=s.replace('        capture.begin(this.last);','        capture.begin(this.last,this.serial);')
s=s.replace('capture.begin(this.last,this.serial);','capture.begin(this.last);')
p.write_text(s)
