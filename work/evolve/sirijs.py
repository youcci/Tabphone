from pathlib import Path
p=Path("app/metal-pipeline.mjs")
s="import {siriProfile,siriPrelude} from './metal-siri.mjs';\n"+p.read_text()
s=s.replace("    const fixed=vs===", "    const siri=siriProfile(vs,fs);\n    const fixed=vs===").replace('if(!luma&&!fixed&&','if(!siri&&!luma&&!fixed&&').replace('const format=glassFormats.has(target)&&','const format=(glassFormats.has(target)||siri===68&&target===10)&&').replace('check(format&&(samples===1','check((siri!==70||samples===4)&&format&&(samples===1').replace('check(fixed&&n<=128','check((fixed||siri===72)&&n<=128').replace('const count=fixed||luma?4:3;', 'const count=siri?0:fixed||luma?4:3;').replace("check(u32(v,84)>0&&u32(v,84)<=count","check((siri||u32(v,84)>0)&&u32(v,84)<=count").replace('luma?11:fixed?9:4,','siri|| (luma?11:fixed?9:4),').replace('luma?12:fixed?10:profile+5,','siri?siri+1:luma?12:fixed?10:profile+5,').replace("label:'Guest QuartzCore',code:(luma?", "label:siri?'Guest SiriUICore':'Guest QuartzCore',code:(siri?siriPrelude(siri):luma?").replace('format,fixed,textured,luma,','format,fixed,textured,luma,siri,')
p.write_text(s)
p=Path('app/metal-render.mjs')
s="import {siriBindings,snapshotSamples} from './metal-siri.mjs';\n"+p.read_text()
s=s.replace('this.vertex=new Map();','this.vertexTextures=new Map();this.vertex=new Map();').replace('      case 4160:', '      case 4159:case 4160:').replace('i++)this.textures.set(q(0)+i,obj(2+i));','i++)(op===4159?this.vertexTextures:this.textures).set(q(0)+i,obj(2+i));')
s=s.replace('if(!pipe.fixed&&!pipe.luma)', 'if(!pipe.siri&&!pipe.fixed&&!pipe.luma)').replace('    this.reserve(464);\n    const uniforms=gpu.createBuffer({size:464,','    const size=pipe.siri?512:464;\n    this.reserve(size);\n    const uniforms=gpu.createBuffer({size,').replace('    copy(this.vertex,2,368,64);', '    if(!pipe.siri)copy(this.vertex,2,368,64);').replace('    if(pipe.luma){','    if(pipe.siri){\n      siriBindings(this,pipe.siri,entries,copy);\n    }else if(pipe.luma){')
s=s.replace('      if(d.pipe.luma){','''      if(d.pipe.siri===70){
        pass.end();
        snapshotSamples(this);
        pass=begin({...this.color,loadOp:'load',storeOp:'store'});
      }
      if(d.pipe.luma){''')
s=s.replace('  check(bytesPerRow>=w*texture.bpp&&bytesPerRow%4===0&&\n    ((!bytesPerImage&&d===1)||bytesPerImage>=h*bytesPerRow&&bytesPerImage%4===0),\'image pitch\');','''  check(bytesPerRow>=w*texture.bpp&&bytesPerRow%texture.bpp===0&&offset%texture.bpp===0&&
    (d===1||bytesPerImage>=h*bytesPerRow&&bytesPerImage%texture.bpp===0),'image pitch');''').replace('  if(!upload&&span>w*h*d*texture.bpp)get(bufferId,offset,span);\n  const buffer=get(bufferId,offset,span,!upload);','''  // R8 mip tails can have one or two bytes per row. WebGPU's image
  // offset follows texel alignment, but shared buffer writes are words.
  const first=offset-offset%4,length=Math.ceil((offset+span)/4)*4-first;
  if(!upload&&length>w*h*d*texture.bpp)get(bufferId,first,length);
  const buffer=get(bufferId,first,length,!upload);''')
p.write_text(s)
