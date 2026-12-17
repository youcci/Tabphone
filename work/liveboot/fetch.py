from pathlib import Path
p=Path("app/metal-pipeline.mjs")
s=p.read_text()
s=s.replace("const colorPrelude=textured=>","const colorPrelude=(textured,fetchColor)=>")
s=s.replace("@group(0) @binding(2) var imageSampler:sampler;","""@group(0) @binding(2) var imageSampler:sampler;
@group(0) @binding(3) var prior:texture_2d<f32>;
@group(0) @binding(4) var noiseTexture:texture_2d<f32>;
@group(0) @binding(5) var noiseSampler:sampler;""")
s=s.replace("  return ${textured?'airTextured(quantizeToF16(v.color),v.uv)':'airColor(quantizeToF16(v.color))'};", """  let background=${fetchColor?'quantizeToF16(textureLoad(prior,vec2i(v.position.xy),0))':'vec4f(0)'};
  return ${textured?'airTextured(quantizeToF16(v.color),v.uv,v.position,background)':'airColor(quantizeToF16(v.color),v.position,background)'};""")
s=s.replace('    const gpu=cmd.gpu;\n    gpu.pushErrorScope', '''    const fetchColor=luma||!!(frag.resources&8),noiseScale=!!(frag.resources&16),noise=!!(frag.resources&32);
    check(!fetchColor||samples===1,'multisample framebuffer input');
    const gpu=cmd.gpu;
    gpu.pushErrorScope''')
s=s.replace('colorPrelude(textured):','colorPrelude(textured,fetchColor):')
s=s.replace('fixedBytes,uvMatrix,sampled,lodBias,luma,siri','fixedBytes,uvMatrix,sampled,lodBias,fetchColor,noiseScale,noise,luma,siri')
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text()
i=s.index('      if(!this.prior){')
j=s.index('      copy(this.vertex,3',i)
prior=s[i:j]
s=s[:i]+s[j:]
s=s.replace('    if(pipe.material){','''    if(pipe.fetchColor||pipe.luma){
      const t=this.target;
'''+prior+'''      entries.push({binding:3,resource:this.prior.createView()});
    }
    if(pipe.material){''')
s=s.replace('{binding:2,resource:this.cmd.sampler},{binding:3,resource:this.prior.createView()}','{binding:2,resource:this.cmd.sampler}')
s=s.replace('      if(pipe.sampled){','''      if(pipe.noiseScale)copy(this.fragment,5,4,2);
      if(pipe.noise){
        const t=this.textures.get(9);
        check(t?.kind==='texture'&&!t.volume&&t.slices===1&&t.samples===1&&t.handle!==this.target.handle&&
          (t.glass||['r8unorm','r16float'].includes(t.format)),'noise texture');
        if(!this.inputs.has(t))this.sync(t,false);
        this.inputs.add(t);
        this.cmd.noiseSampler??=gpu.createSampler({addressModeU:'repeat',addressModeV:'repeat'});
        entries.push({binding:4,resource:gpuView(t)},{binding:5,resource:this.cmd.noiseSampler});
      }
      if(pipe.sampled){''')
s=s.replace('d.pipe.luma','(d.pipe.fetchColor||d.pipe.luma)')
p.write_text(s)
p=Path('app/metal-state.mjs')
p.write_text(p.read_text().replace('(!pipe.luma||primitive===3)','(!(pipe.fetchColor||pipe.luma)||primitive===3)'))
