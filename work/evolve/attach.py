from pathlib import Path
for name in ['render','compute']:
    p=Path(f'app/metal-{name}.mjs')
    s=p.read_text()
    s="import {residency} from './metal-wire.mjs';\n"+s
    tags='case 4171:case 4172:case 4173:case 4174:' if name=='render' else 'case 8209:case 8210:'
    s=s.replace('    switch(op){','    switch(op){\n      '+tags+'\n        residency(op,v,this.cmd.objects);break;',1)
    p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text()
idx=s.index('export class Render')
s=s[:idx]+'''// A pass uses the selected level's dimensions for the scissor, viewport,
// attachment compatibility and framebuffer snapshots.
function attachmentLevel(t,level){
  check(t?.kind==='texture'&&level<t.mips&&!t.packed&&!t.aspect&&!t.volume,'attachment level');
  if(!level)return t;
  return {...t,width:Math.max(1,t.width>>level),height:Math.max(1,t.height>>level),
    baseMip:(t.baseMip??0)+level,mips:1};
}

function resolveTarget(t,resolve,level,slice){
  const r=attachmentLevel(resolve,level);
  check(t.samples===4&&r.samples===1&&r.format===t.format&&slice<r.slices&&
    r.width===t.width&&r.height===t.height,'resolve target');
  return slice?{...r,baseSlice:(r.baseSlice??0)+slice,slices:1}:r;
}

'''+s[idx:]
s=s.replace("const target=count&&u64(v,152)?cmd.objects.get(u64(v,152)):this.depth?.texture;","const target=count&&u64(v,152)?attachmentLevel(cmd.objects.get(u64(v,152)),u32(v,212)):this.depth?.texture;")
i=s.index('      const t=cmd.objects.get(id),load=')
j=s.index('      const clearValue=',i)
s=s[:i]+'''      const level=u32(v,p+60),slice=u32(v,p+64);
      const t=i?attachmentLevel(cmd.objects.get(id),level):target;
      const load=u32(v,p+48),store=u32(v,p+52),resolveId=u64(v,p+8);
      const key=id+':'+level+':'+slice;
      check(!seen.has(key)&&load<=2&&store<=4&&
        [56,68,80,84].every(j=>!u32(v,p+j)),'attachment state '+i);
      seen.add(key);
      let resolve;
      if(resolveId){
        const mip=u32(v,p+72),layer=u32(v,p+76),rkey=resolveId+':'+mip+':'+layer;
        check(!seen.has(rkey),'duplicate resolve');
        resolve=resolveTarget(t,cmd.objects.get(resolveId),mip,layer);
        seen.add(rkey);
      }
'''+s[j:]
s=s.replace("const color={view:gpuView(t,0,1,u32(v,p+64))", "const color={view:gpuView(t,0,1,slice)").replace('this.colors[i]={color,t,store,resolve,slice:u32(v,p+64)}','this.colors[i]={color,t,store,resolve,slice}')
s=s.replace('      case 4132:', '''      case 4151:{
        const entry=this.colors[q(4)];
        check(entry&&v.byteLength===48&&!q(2)&&!q(5),'resolve descriptor');
        entry.resolve=q(0)?resolveTarget(entry.t,obj(0),q(3),q(1)):undefined;
        break;
      }
      case 4132:''')
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('      [draw setDepthStencilState:trial?state:less];','''      [draw setDepthStencilState:trial?state:less];
      if(!trial)[draw useResource:background usage:MTLResourceUsageRead stages:MTLRenderStageFragment];''')
s=s.replace('      [compute setComputePipelineState:image];','''      [compute setComputePipelineState:image];
      [compute useResource:background usage:MTLResourceUsageRead];''')
s=s.replace('levels.usage=MTLTextureUsageShaderRead|MTLTextureUsagePixelFormatView;', 'levels.usage=MTLTextureUsageShaderRead|MTLTextureUsagePixelFormatView|MTLTextureUsageRenderTarget;')
s=s.replace('    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;', '    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;')
i=s.index('    [cb commit];[cb waitUntilCompleted];\n    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;')
s=s[:i]+'''    MTLRenderPassDescriptor *mipPass=[MTLRenderPassDescriptor renderPassDescriptor];
    mipPass.colorAttachments[0].texture=mipmap;
    mipPass.colorAttachments[0].level=5;
    mipPass.colorAttachments[0].clearColor=MTLClearColorMake(1,0,0,1);
    mipPass.colorAttachments[0].loadAction=MTLLoadActionClear;
    mipPass.colorAttachments[0].storeAction=MTLStoreActionStore;
    id<MTLRenderCommandEncoder> mipDraw=[cb renderCommandEncoderWithDescriptor:mipPass];
    [mipDraw useHeap:heap];
    [mipDraw endEncoding];
    blit=[cb blitCommandEncoder];
    for(unsigned level=4;level<=5;level++){
      [blit copyFromTexture:mipmap sourceSlice:0 sourceLevel:level sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(4,4,1) toBuffer:dst destinationOffset:level==4?3328:3584
        destinationBytesPerRow:4 destinationBytesPerImage:16];
    }
    [blit endEncoding];
'''+s[i:]
s=s.replace('      if(i==3072)expected=0x37;', '''      if(i==3072||(i>=3328&&i<3344))expected=0x37;
      if(i>=3584&&i<3600)expected=0xff;''').replace('    puts("Metal: R8 mip tails verified");','''    puts("Metal: mip render target and residency verified");
    puts("Metal: R8 mip tails verified");''')
p.write_text(s)
