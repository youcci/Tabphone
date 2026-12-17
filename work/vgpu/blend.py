from pathlib import Path
p=Path('app/metal-pipeline.mjs')
s=p.read_text()
a=s.index('// MTLPixelFormat')
b=s.index('const colorPrelude')
comment=s[a:b]
s=s[:a]+s[b:]
s=s.replace('const formats=new Map([',comment+'const formats=new Map([')
s=s.replace('export async function pipeline', '''// RGFX preserves Metal's enum values. Color and alpha equations are
// independent, and the Metal write-mask bits run in the opposite order.
export function colorTarget(v,format){
  const mask=u32(v,160);
  check(mask<=15,'color mask');
  const writeMask=(mask&1)*8+(mask&2)*2+(mask&4)/2+(mask&8)/8;
  if(!u32(v,132))return {format,writeMask};
  const factors=['zero','one','src','one-minus-src','src-alpha','one-minus-src-alpha',
    'dst','one-minus-dst','dst-alpha','one-minus-dst-alpha','src-alpha-saturated'];
  const component=at=>{
    const operation=['add','subtract','reverse-subtract','min','max'][u32(v,at+8)];
    check(operation,'blend operation');
    if(operation==='min'||operation==='max')return {operation,srcFactor:'one',dstFactor:'one'};
    const srcFactor=factors[u32(v,at)],dstFactor=factors[u32(v,at+4)];
    check(srcFactor&&dstFactor,'blend factors');
    return {operation,srcFactor,dstFactor};
  };
  return {format,writeMask,blend:{color:component(136),alpha:component(148)}};
}

export async function pipeline''')
s=s.replace("      &&!u32(v,132)&&u32(v,160)===15&&u32(v,112)===4", "      &&u32(v,112)===4")
s=s.replace("    const api=cmd.compiler;","    const color=colorTarget(v,format);\n    const api=cmd.compiler;").replace("targets:[{format}]", "targets:[color]")
p.write_text(s)
p=Path('app/metal-tests.mjs')
s=p.read_text().replace("import {MetalLink}", "import {colorTarget} from './metal-pipeline.mjs';\nimport {MetalLink}")
s+="""
test('Metal color mask and premultiplied source-over blend equations',()=>{
  const v=view(new Uint8Array(168));
  set(v,160,12);set(v,132,1);
  for(const start of [136,148]){set(v,start,1);set(v,start+4,5);}
  const target=colorTarget(v,'bgra8unorm');
  assert.equal(target.writeMask,3);
  assert.deepEqual(target.blend.alpha,{operation:'add',srcFactor:'one',dstFactor:'one-minus-src-alpha'});
  assert.deepEqual(target.blend.color,target.blend.alpha);
  set(v,136,18);
  assert.throws(()=>colorTarget(v,'bgra8unorm'),/blend factors/);
});
"""
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('        p.fragmentFunction=[lib newFunctionWithName:variants[trial-1]];', '''        p.fragmentFunction=[lib newFunctionWithName:variants[trial-1]];
        if(trial==4){
          p.colorAttachments[0].blendingEnabled=YES;
          p.colorAttachments[0].sourceRGBBlendFactor=MTLBlendFactorOne;
          p.colorAttachments[0].sourceAlphaBlendFactor=MTLBlendFactorOne;
          p.colorAttachments[0].destinationRGBBlendFactor=MTLBlendFactorOneMinusSourceAlpha;
          p.colorAttachments[0].destinationAlphaBlendFactor=MTLBlendFactorOneMinusSourceAlpha;
        }''')
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace("  if(virtualGPU)await setupMetalDisk(disks,data.archive,data.record,data.compiler,s=>{log+='[GPU] '+s+'\\n';});", """  if(virtualGPU){
    const metal=await setupMetalDisk(disks,data.archive,data.record,data.compiler,s=>{log+='[GPU] '+s+'\\n';});
    metal.gpu.lost.then(()=>{if(!finished)finish(Error('Virtual Metal lost its WebGPU device. Restart the guest.'));});
  }""")
p.write_text(s)
