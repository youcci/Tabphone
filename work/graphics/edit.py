from pathlib import Path
p=Path('app/worker.mjs')
s=p.read_text()
s="import {readSwap} from './swap.mjs';\n"+s
s=s.replace('let paused=false','let swaps, direct=false,lastCounts=0n;\nlet paused=false')
s=s.replace('  const steps=executed();','''  if(direct){
    const c=swaps.vetro_swap_counts();
    if(c!==lastCounts){
      log+='[display] SwapEnd '+(c>>32n)+', panel fallback '+(c&0xffffffffn)+'\\n';
      lastCounts=c;
    }
  }
  const steps=executed();''')
s=s.replace('    stats();','''    if(direct&&panel){
      const command=readSwap(swaps,panel);
      if(command)onDisplay(command,[command.pixels]);
    }
    stats();''')
s=s.replace('  machine=new Machine(exports','  if(cpus>1)swaps=exports;\n  machine=new Machine(exports')
s=s.replace("  if(data.type==='recycle')","""  if(data.type==='direct'&&swaps){
    direct=!!data.enabled;
    swaps.vetro_swap_enable(+direct);
    return;
  }
  if(data.type==='recycle')""")
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("      $('format').textContent=backend+' · '+w+' × '+h;", """      vm?.postMessage({type:'direct',enabled:backend==='WebGPU'});
      $('format').textContent=backend+' · '+w+' × '+h;""")
s=s.replace('    const pixels=display.show(d);',"""    const pixels=display.show(d);
    if(d.command==='SwapEnd'&&display.ctx){
      $('format').textContent='WebGPU · SwapEnd · '+d.w+' × '+d.h;
      c.dataset.swap=d.swap;
      c.dataset.surface=d.surface;
    }""")
p.write_text(s)
p=Path('app/display.mjs')
s=p.read_text().replace('// The panel delivers complete, tightly packed RGBA8 images. Keep a single','// Translate IOSurface swaps and packed RGBA panel frames. Keep one')
s=s.replace('const changed = !previous || w!==previous.w || h!==previous.h;',"""const changed = !previous || w!==previous.w || h!==previous.h ||
                    frame.format!==previous.format;""")
s=s.replace("size:[w,h],format:'rgba8unorm',","size:[w,h],format:frame.format||'rgba8unorm',")
s=s.replace('{bytesPerRow:4*w}','{bytesPerRow:frame.stride||4*w}')
s=s.replace('new ImageData(new Uint8ClampedArray(pixels),w,h)','new ImageData(recover(this.last),w,h)')
s+="""
// Device loss can race a SwapEnd already in transit. Draw that last surface
// once in software while the worker returns to the guest's panel service.
export function recover({pixels,format,w,h,stride}){
  if(!format)return new Uint8ClampedArray(pixels);
  const out=new Uint8ClampedArray(w*h*4);
  const half=format==='rgba16float';
  const src=new DataView(pixels);
  for(let y=0,d=0;y<h;y++){
    for(let x=0,i=y*stride;x<w;x++,i+=half?8:4){
      if(half){
        for(let j=0;j<3;j++){
          const bits=src.getUint16(i+2*j,true),e=(bits>>10)&31,m=bits&1023;
          out[d++]=bits>>15||e===31&&m?0:e>=15?255:Math.round(255*(e?1024+m:m)*2**((e||1)-25));
        }
      }else{
        out[d++]=src.getUint8(i+2);out[d++]=src.getUint8(i+1);out[d++]=src.getUint8(i);
      }
      out[d++]=255;
    }
  }
  return out;
}
"""
p.write_text(s)
for file in ['app/measure.mjs','latency.mjs']:
 p=Path(file)
 s=p.read_text().replace('pending={data:new Uint8Array(data),width:size[0],height:size[1]};',"""const format=target.texture.format;
        const half=format==='rgba16float';
        pending={data:half?new Float16Array(data):new Uint8Array(data),width:size[0],
                 height:size[1],pitch:layout.bytesPerRow/(half?2:1),format};""")
 old='''        const i=(y*pixels.width+x)*4;
        const r=pixels.data[i],g=pixels.data[i+1],b=pixels.data[i+2];'''
 new='''        const i=y*(pixels.pitch||pixels.width*4)+x*4;
        const bgra=pixels.format==='bgra8unorm',scale=pixels.format==='rgba16float'?255:1;
        const r=pixels.data[i+(bgra?2:0)]*scale,g=pixels.data[i+1]*scale,b=pixels.data[i+(bgra?0:2)]*scale;'''
 if file=='latency.mjs':
    old='const i=(y*d.width+x)*4,r=d.data[i],g=d.data[i+1],b=d.data[i+2];'
    new=new.replace('pixels','d')
    s=s.replace("label==='pairednew'","label==='release'").replace("const format=target.texture.format;","const format=target.texture.format; console.log('TEXTURE',format,layout.bytesPerRow);")
 assert old in s
 p.write_text(s.replace(old,new))
