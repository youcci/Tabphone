from pathlib import Path
src=Path('vgpu/fixed-one/lib.rs').read_text()
s=src.replace('    if fixed {\n        check_fixed(&e, vertex)?;', '''    let textured=fixed&&e.ep.params.iter().any(|p|p.param==6);
    if fixed {
        check_fixed(&e, vertex,textured)?;''').replace('        fixed,\n        layout,', '        fixed,\n        textured,\n        layout,').replace('fn check_fixed(e: &air::Entry, vertex: bool)', 'fn check_fixed(e: &air::Entry, vertex: bool,textured:bool)')
s=s.replace('    if vertex {\n        if !matches!', '''    if vertex {
        let color_slot=if textured {2} else {1};
        if textured && outputs.get(1).is_none_or(|o|o.field!=8||o.name.as_ref().is_none_or(|n|n.to_string()!="texcoord0A_lin")){
            return Err("fixed vertex coordinate");
        }
        if !matches!''',1).replace('outputs.len() != 2','outputs.len() != color_slot+1',1).replace('outputs[1].field != 12','outputs[color_slot].field != 12').replace('|| outputs[1]\n','|| outputs[color_slot]\n',1).replace('|| e.ep.params.len() != 5','|| e.ep.params.len() != 4+color_slot',1)
s=s.replace('                (Buffer(b), 4) => b.location.index', '''                (Buffer(b),5)=>b.location.index==AbiInt::Const(3),
                (Buffer(b), 4) => b.location.index''',1).replace('p.param != [0, 2, 3, 4, 5][i]','p.param != [0, 2, 3, 4, 5,6][i]').replace('["float4", "float2", "float2", "half4", "float4x4"][i]','["float4", "float2", "float2", "half4", "float4x4","float4"][i]')
s=s.replace('        let mut color = false;', '        let mut color = false;\n        let mut sampled=0;')
s=s.replace('                (Builtin(_), 0 | 11)', '''                (FragmentInput(v),6) if matches!(v.interpolation,Interpolation::Smooth{sampling:Sampling::Center,perspective:false})&&p.name.as_ref().is_some_and(|n|n.to_string()=="texcoord0A_lin")=>sampled|=1,
                (Buffer(b),15) if b.location.index==AbiInt::Const(2)=>sampled|=2,
                (Texture(t),23) if t.location.index==AbiInt::Const(3)=>sampled|=4,
                (Sampler{location},39) if location.index==AbiInt::Const(0)=>sampled|=8,
                (Builtin(_), 0 | 11)''').replace('        if !color {','        if !color || sampled!=if textured {15}else{0} {')
s=s.replace('    fixed: bool,','    fixed: bool,\n    textured:bool,')
s=s.replace('|| (!self.vertex && a.index() == 10)', '|| (!self.vertex && (a.index()==10||(self.textured&&a.index()==6)))')
s=s.replace('            Value::Arg(_) if self.fixed => Err("fixed address"),','''            Value::Arg(a) if self.textured&&self.vertex&&a.index()==6=>Ok(Address{base:432,end:448}),
            Value::Arg(a) if self.textured&&!self.vertex&&a.index()==15=>Ok(Address{base:0,end:4}),
            Value::Arg(_) if self.fixed => Err("fixed address"),''')
s=s.replace('            A::Math(m) => match m.f {','''            A::BoolReduce(r) if c.args.len()==1=>if r.all{"all"}else{"any"},
            A::Texture(t) if self.textured&&matches!(t.op,TexOp::Sample{compare:false,lod:LodMode::Bias,offset:true})=>{
                let [tex,Value::Arg(sampler),uv,_,offset,_,bias,_,_]=&*c.args else{return Err("fixed sample");};
                let incoming=|value:Value|->Option<usize>{
                    let Value::Inst(id)=value else{return None;};
                    let inst=self.e.module.func(self.e.func)?.body.as_ref()?.insts.get(id)?;
                    let InstKind::Phi{incoming,..}=&inst.kind else{return None;};
                    if let [(Value::Arg(a),_)]=&**incoming{Some(a.index())}else{None}
                };
                if incoming(*tex)!=Some(23)||sampler.index()!=39||incoming(*uv)!=Some(6)||self.index(*offset)?!=0{return Err("texture source");}
                // The selected UV comes directly from a linear varying. Its
                // derivatives are taken in uniform control flow at entry.
                let lod=self.val(*bias)?;
                Ok::<String,&'static str>(format!("quantizeToF16(textureSampleGrad(sourceTexture,imageSampler,{},dx*exp2({lod}),dy*exp2({lod})))",self.val(*uv)?)).map_or_else(|e|return Err(e),|s|return Ok(s))?
            }
            A::Math(m) => match m.f {''')
s=s.replace("                Ok::<String,&'static str>(format!", "                return Ok(format!").replace(')).map_or_else(|e|return Err(e),|s|return Ok(s))?', '));')
s=s.replace('        } else if self.fixed {\n            String::from("fn airColor', '''        } else if self.textured {
            String::from("fn airTextured(a10:vec4f,a6:vec2f)->vec4f {\\nlet dx=dpdx(a6);let dy=dpdy(a6);var pc=0u;var prev=0u;\\n")
        } else if self.fixed {
            String::from("fn airColor''')
s=s.replace('                    I::Phi { incoming, .. } => {','''                    I::Phi{..} if self.textured&&matches!(self.ty(inst.ty)?,Type::Ptr{..})=>continue,
                    I::Phi { incoming, .. } => {''').replace('                                12 => "color",','                                8 if self.textured=>"uv",\n                                12 => "color",')
s=s.replace('                    I::ICmp {\n                        pred: IntPredicate::Eq,', '''                    I::ICmp{pred:IntPredicate::Ne,a,b}=>bin("!=",a,b)?,
                    I::ICmp {
                        pred: IntPredicate::Eq,''')
Path('metal-bridge/src/lib.rs').write_text(s)
