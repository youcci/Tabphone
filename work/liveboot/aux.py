from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text()
s=s.replace('                (Texture(t), 29)', '''                (Texture(t),24) if t.location.index==AbiInt::Const(4)=>{},
                (Sampler{location},40) if location.index==AbiInt::Const(1)=>{},
                (Texture(t), 29)''',1)
i=s.index('                let incoming = |value: Value| -> Option<usize> {')
j=s.index('                if let Value::Const(cid) = sampler',i)
a=s[i:j].replace('                let incoming = |value: Value| -> Option<usize> {','    fn fixed_arg(&self,value:Value)->Option<usize>{').rstrip()[:-1]
s=(s[:i]+s[j:]).replace('incoming(*tex)','self.fixed_arg(*tex)').replace('incoming(*uv)','self.fixed_arg(*uv)')
s=s.replace('    fn call(&self, c:',a+'\n    fn call(&self, c:')
i=s.index('                    let [(g, s)] = self.e.static_samplers')
j=s.index('                let Value::Arg(sampler)',i)
s=s[:i]+'''                    let Some(Const::GlobalAddr(global))=self.e.module.consts().get(*cid).map(|c|&c.value) else{return Err("fixed sampler global");};
                    let (_,s)=self.e.static_samplers.iter().find(|(g,_)|g==global).ok_or("fixed sampler index")?;
                    if s.address_s!=s.address_t||s.coordinates!=Coordinates::Normalized||s.min_filter!=s.mag_filter||
                        s.mip_filter!=MipFilter::None||self.index(*offset)?!=0||self.index(*mode)?!=0{return Err("fixed sampler state");}
                    let pair=match (self.fixed_arg(*tex),s.address_s,s.min_filter){
                        (Some(29),AddressMode::Repeat,Filter::Nearest)=>"noiseTexture,noiseSampler",
                        (Some(24),AddressMode::ClampToEdge,Filter::Linear)=>"auxTexture,auxSampler",
                        _=>return Err("fixed sampler pair")
                    };
                    return Ok(format!("quantizeToF16(textureSampleLevel({pair},{},0.0))",self.val(*uv)?));
                }
'''+s[j:]
s=s.replace('''if matches!(c.args.get(1), Some(Value::Const(_))) {
                                32''','''if matches!(c.args.get(1), Some(Value::Const(_))) {
                                if self.fixed_arg(c.args[0])==Some(24){64}else{32}''')
s=s.replace('if self.profile >= 118\n                            && matches!(&c.callee, Callee::Air{op:A::Derivative','if (self.profile >= 118||self.fixed)\n                            && matches!(&c.callee, Callee::Air{op:A::Derivative')
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace('@group(0) @binding(5) var noiseSampler:sampler;', '''@group(0) @binding(5) var noiseSampler:sampler;
@group(0) @binding(6) var auxTexture:texture_2d<f32>;
@group(0) @binding(7) var auxSampler:sampler;''').replace('noiseScale,noise,luma,siri','noiseScale,noise,aux:!!(frag.resources&64),luma,siri')
p.write_text(s)
p=Path("app/metal-render.mjs")
s=p.read_text().replace('      if(pipe.noise){','''      if(pipe.aux){
        const t=this.textures.get(4);
        check(t?.kind==='texture'&&!t.volume&&t.slices===1&&t.samples===1&&t.handle!==this.target.handle&&
          (t.glass||['r8unorm','r16float','rg8unorm','rg16float'].includes(t.format)),'aux texture');
        if(!this.inputs.has(t))this.sync(t,false);
        this.inputs.add(t);
        this.cmd.edgeSampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
        entries.push({binding:6,resource:gpuView(t)},{binding:7,resource:this.cmd.edgeSampler});
      }
      if(pipe.noise){''')
p.write_text(s)
