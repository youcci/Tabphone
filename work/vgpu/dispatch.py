from pathlib import Path
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace('function compile(api','export function compile(api')
s=s.replace('const glassFormats=',"export const storageFormats=new Set(['rgba8unorm','rgba16float','rgba32float','r32float','rg32float']);\nconst glassFormats=")
s=s.replace('(fmt===43?0:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING);','(fmt===43?0:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING)|\n    (storageFormats.has(format)?GPUTextureUsage.STORAGE_BINDING:0);')
s=s.replace('(u32(v,68)&3)===1','!(u32(v,68)&~5)').replace("  const state=cmd.gpu.createSampler", """  const normalized=!!(u32(v,68)&1);
  check(normalized||(!mips&&addressModeU==='clamp-to-edge'&&addressModeV==='clamp-to-edge'&&minFilter===magFilter),'pixel sampler');
  const state=cmd.gpu.createSampler""").replace("kind:'sampler',state,size:0","kind:'sampler',state,normalized,size:0")
p.write_text(s)
p=Path('app/metal-render.mjs')
p.write_text(p.read_text().replace("sampler?.kind==='sampler'&&source", "sampler?.kind==='sampler'&&sampler.normalized&&source"))
p=Path('app/metal-commands.mjs')
s="import {Compute,computePipeline} from './metal-compute.mjs';\n"+p.read_text()
s=s.replace('    if(op===525)', '    if(op===526)return computePipeline(this,id,bytes,seq);\n    if(op===525)')
s=s.replace('    let render,active','    let render,compute,active')
s=s.replace('        if(op===1){','''        if(op===2){
          check(!active,'nested compute');active=2;
          compute=new Compute(v,this,get,encoder,scratch,sync,reserve);continue;
        }
        if(op===1){''')
s=s.replace("        check(active===3,'unsupported encoder '+op);","        if(active===2){compute.op(op,v);continue;}\n        check(active===3,'unsupported encoder '+op);")
p.write_text(s)
p=Path('app/metal-tests.mjs')
p.write_text(p.read_text().replace('...op(5,id,value),...op(2)','...op(5,id,value),...op(999)'))
