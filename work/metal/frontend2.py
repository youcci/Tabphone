from pathlib import Path
p=Path('app/metal.mjs')
s=p.read_text().replace('airGlass(v.pos,uv,uv,v.index)','airGlass(v.pos,uv,uv,v.index,footprint)')
s=s[:s.index('export async function makeMetalPipelines')]+'''async function variant(device,layout,shader,source){
  if(!source)return null;
  const code=shader.replace('// AIR background',translated)
    .replace('// AIR derivative','let footprint=fwidth(airSdf(p/g.screen.xy,min(23u,v.index)).x);')+bindings+source;
  let built,errors;
  device.pushErrorScope('validation');
  try{
    const module=device.createShaderModule({label:'QuartzCore glass background',code});
    built=Promise.all(['rgba8unorm','bgra8unorm'].map(format=>device.createRenderPipelineAsync({
      label:'Translated glass',layout,vertex:{module,entryPoint:'vertex'},
      fragment:{module,entryPoint:'shade',targets:[{format}]}
    })));
  }finally{errors=device.popErrorScope();}
  const [[rgba,bgra],failure]=await Promise.all([built,errors]);
  if(failure)throw Error('WebGPU rejected the Metal shader');
  return {rgba8unorm:rgba,bgra8unorm:bgra};
}

export async function makeMetalPipelines(device,shader,sources){
  // Identical resource ABI, so switching functions at draw time only
  // changes the pipeline. An unsupported variant cannot disable the rest.
  const visibility=GPUShaderStage.FRAGMENT;
  const group=device.createBindGroupLayout({entries:[
    {binding:0,visibility,buffer:{}},{binding:1,visibility,texture:{}},
    {binding:2,visibility,sampler:{}},{binding:3,visibility,texture:{}},
    {binding:5,visibility,texture:{viewDimension:'2d-array'}},{binding:8,visibility,buffer:{}}
  ]});
  const layout=device.createPipelineLayout({bindGroupLayouts:[group]});
  const functions=await Promise.all(Array.from({length:4},(_,i)=>
    variant(device,layout,shader,sources[i]).catch(()=>null)));
  const first=functions.findIndex(Boolean);
  if(first<0)throw Error('No compatible QuartzCore shader');
  return {group,functions,first};
}
'''
p.write_text(s)
p=Path('app/glass.mjs')
s=p.read_text().replace('  let p=v.pos.xy;','  let p=v.pos.xy;\n  // AIR derivative').replace('layout:(this.metal||this.pipelines)[this.raw.format].getBindGroupLayout(0)','layout:this.metal?.group||this.pipelines[this.raw.format].getBindGroupLayout(0)')
s=s.replace('    this.early=this.mixed=false;this.shaped=0;', '    this.early=this.mixed=false;this.shaped=0;this.variants=0;')
s=s.replace('''    pass.setPipeline((this.metal||this.pipelines)[texture.format]);pass.setBindGroup(0,full?this.shadeGroup(pending.filtered):this.groups[2]);''','''    let current=null;
    const select=kind=>{
      // The software path has no command encoder. Choose the closest
      // available function for each recognized class of material.
      const wanted=[0,0,1,3,2,0][kind];
      let next=this.pipelines[texture.format];
      if(this.metal){
        const {functions,first}=this.metal;
        const id=functions[wanted]?wanted:first;
        next=functions[id][texture.format];
        if(kind)this.variants|=1<<id;
      }
      if(next!==current){pass.setPipeline(next);current=next;}
    };
    select(0);
    pass.setBindGroup(0,full?this.shadeGroup(pending.filtered):this.groups[2]);''').replace('      const b=plates[i];\n      pass.setScissorRect','      const b=plates[i];\n      select(b.kind);\n      pass.setScissorRect')
p.write_text(s)
p=Path('app/display.mjs')
s=p.read_text().replace('          this.canvas.dataset.metal=this.glass.metal?this.canvas.dataset.glass:0;', '''          this.canvas.dataset.metal=this.glass.variants?this.canvas.dataset.glass:0;
          this.canvas.dataset.metalVariants=this.glass.variants;''').replace('delete this.canvas.dataset.metal;', 'delete this.canvas.dataset.metal;\n          delete this.canvas.dataset.metalVariants;').replace('    delete this.canvas.dataset.metal;\n          delete this.canvas.dataset.metalVariants;\n    delete','    delete this.canvas.dataset.metal;\n    delete this.canvas.dataset.metalVariants;\n    delete')
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("    const pixels=display.show(d);","""    const pixels=display.show(d);
    $('glass-label').title=+c.dataset.metal>0?
      'QuartzCore glass translated to WebGPU · '+c.dataset.metal+' surfaces':
      c.dataset.metalState==='ready'?'QuartzCore loaded · No recognized glass on this frame':
      'WebGPU glass approximation';""")
p.write_text(s)
