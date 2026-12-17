from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('mod maps;','mod blur;\nmod maps;').replace('    let map = (74', '    let blur = (80..92).contains(&profile);\n    let map = (74')
s=s.replace('        74..=79 =>', '        80..=91 if params.is_empty()=>blur::NAMES[profile-80],\n        74..=79 =>')
s=s.replace('matches!(profile, 4 | 9 | 11)','matches!(profile, 4 | 9 | 11 | 80)')
s=s.replace('    if map {\n        maps::check', '    if blur {blur::check(&e,profile)?;}else if map {\n        maps::check')
s=s.replace('            Value::Arg(a) if self.luma && !self.vertex && a.index() == 4', '            Value::Arg(a) if (81..92).contains(&self.profile)&&a.index()==5=>Ok(Address{base:96,end:98}),\n            Value::Arg(a) if self.luma && !self.vertex && a.index() == 4')
s=s.replace('        let fun = match op {','''        let fun = match op {
            A::Texture(t) if (81..92).contains(&self.profile)=>{
                let [Value::Arg(tex),Value::Arg(sampler),uv,_,offset,mode,lod,_,_]=&*c.args else{return Err("blur sample");};
                if tex.index()!=2 || sampler.index()!=3 || self.index(*offset)?!=0{return Err("blur resource");}
                let name=match t.op {
                    TexOp::Sample{compare:false,lod:LodMode::Level,offset:true} if self.index(*mode)?==1=>"textureSampleLevel",
                    TexOp::Sample{compare:false,lod:LodMode::Bias,offset:true} if self.index(*mode)?==0=>"textureSampleBias",
                    _=>return Err("blur sampling mode"),
                };
                return Ok(format!("quantizeToF16({name}(sourceTexture,imageSampler,{},{}))",self.val(*uv)?,self.val(*lod)?));
            }''')
s=s.replace('} else if self.luma && self.vertex {','''} else if (81..92).contains(&self.profile) {
            String::from("fn airBlur(a0:vec4f,a1:vec2f)->vec4f {\\nvar pc=0u;var prev=0u;\\n")
        } else if (self.luma||self.profile==80) && self.vertex {''')
s=s.replace('                let expr = match &inst.kind {','''                let expr = match &inst.kind {
                    I::Gep{base,indices,..} if (81..92).contains(&self.profile)=>{
                        self.addresses[id.index()]=Some(self.blur_gep(*base,indices)?);
                        continue;
                    }''')
p.write_text(s)
