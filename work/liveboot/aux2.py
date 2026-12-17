from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text()
s=s.replace("b.blocks.len() > if kernel", "b.blocks.len() > if kernel||fixed")
s=s.replace('        if a.base < 16 || indices.is_empty()', '''        if a.base==0 && indices.len()==1 && self.index(indices[0])?==1&&matches!(self.ty(ty)?,Type::Float){
            return Ok(Address{base:4,end:8});
        }
        if a.base < 16 || indices.is_empty()''')
s=s.replace('Ok(Address { base: 4, end: 6 })','Ok(Address { base: 8, end: 10 })').replace('if a.base == 4 {\n                                bindings |= 16;', 'if a.base == 8 {\n                                bindings |= 16;')
s=s.replace('                if !self.textured\n                    || self.fixed_arg(*tex)', '''                if self.textured&&self.fixed_arg(*tex)==Some(24)&&sampler.index()==40&&self.fixed_arg(*uv)==Some(7)&&self.index(*offset)?==0{
                    let lod=self.val(*bias)?;
                    return Ok(format!("quantizeToF16(textureSampleGrad(auxTexture,auxSampler,{},dx1*exp2({lod}),dy1*exp2({lod})))",self.val(*uv)?));
                }
                if !self.textured
                    || self.fixed_arg(*tex)''')
s=s.replace('let dx=dpdx(a6);let dy=dpdy(a6);','let dx=dpdx(a6);let dy=dpdy(a6);let dx1=dpdx(a7);let dy1=dpdy(a7);')
s=s.replace('        let mut bindings = u32::from(self.textured);','        let mut bindings = u32::from(self.textured);\n        let mut second_sampler=false;\n        let mut second_bias=false;')
s=s.replace('                            if a.base >= 16 {','                            if a.base==4{second_bias=true;}\n                            if a.base >= 16 {')
s=s.replace('                            bindings |= if matches!(c.args.get(1), Some(Value::Const(_))) {','''                            bindings |= if matches!(c.args.get(1),Some(Value::Arg(a)) if a.index()==40){second_sampler=true;64}else if matches!(c.args.get(1), Some(Value::Const(_))) {''')
s=s.replace('        Ok((code, bindings))','''        if second_sampler{bindings|=1<<26;}
        if second_bias{bindings|=1<<27;}
        Ok((code, bindings))''')
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace('aux:!!(frag.resources&64),','aux:!!(frag.resources&64),secondSampler:!!(frag.resources&0x4000000),secondBias:!!(frag.resources&0x8000000),')
p.write_text(s)
p=Path("app/metal-render.mjs")
s=p.read_text().replace("if(pipe.lodBias)copy(this.fragment,2,0,4);","if(pipe.lodBias||pipe.secondBias)copy(this.fragment,2,0,pipe.secondBias?8:4);").replace("if(pipe.noiseScale)copy(this.fragment,5,4,2);","if(pipe.noiseScale)copy(this.fragment,5,8,2);")
s=s.replace("        entries.push({binding:6,resource:sampledView(this,t)},{binding:7,resource:this.cmd.edgeSampler});","""        const sampler=this.samplers.get(1);
        check(!pipe.secondSampler||sampler?.normalized,'second sampler');
        entries.push({binding:6,resource:sampledView(this,t)},{binding:7,resource:pipe.secondSampler?sampler.state:this.cmd.edgeSampler});""")
p.write_text(s)
