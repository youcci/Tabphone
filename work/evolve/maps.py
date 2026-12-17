from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('mod siri;', 'mod maps;\nmod siri;').replace('    let siri = (64..74)', '    let map=(74..80).contains(&profile);\n    let siri = (64..74)').replace('        64..=73 =>', '        74..=79 => maps::NAMES[profile-74],\n        64..=73 =>').replace('|| siri && profile.is_multiple_of(2)', '|| (siri||map) && profile.is_multiple_of(2)').replace('    if siri {\n        siri::check', '    if map {maps::check(&e,profile)?;}else if siri {\n        siri::check').replace('        siri,\n        indexed:', '        siri,map,\n        indexed:').replace('    siri: bool,', '    siri: bool,\n    map:bool,')
s=s.replace('            Value::Arg(a) if self.siri => siri::base', '            Value::Arg(a) if self.map=>maps::base(self.profile,a.index()),\n            Value::Arg(a) if self.siri => siri::base')
s=s.replace('            A::Texture(t) if self.siri &&', '''            A::Texture(t) if self.profile==79 && matches!(t.op,TexOp::Sample{compare:false,..})=>{
                let [Value::Arg(tex),Value::Arg(sam),uv,_,offset,mode,_,_,_]=&*c.args else{return Err("copy sample");};
                if tex.index()!=2||sam.index()!=3||self.index(*offset)?!=0||self.index(*mode)?!=0{return Err("copy args");}
                return Ok(format!("quantizeToF16(textureSampleGrad(sourceTexture,imageSampler,{},mapDx,mapDy))",self.val(*uv)?));
            }
            A::Convert(d) if self.map&&d.dst.elem==Elem::F16&&d.src.elem==Elem::F32&&d.dst.lanes==d.src.lanes&&c.args.len()==1&&!d.saturate=>return self.val(c.args[0]),
            A::Texture(t) if self.siri &&''').replace('                if self.siri {\n                    return Ok(format!("fwidth', '''                if self.profile==77&&matches!(c.args[0],Value::Arg(a) if a.index()==1){return Ok("gridWidth".into());}
                if self.siri {
                    return Ok(format!("fwidth''')
s=s.replace('let mut code = if self.siri {', '''let mut code = if self.map {
            let mut s=maps::header(self.profile)?;
            if self.profile==77{s.push_str("let gridWidth=fwidth(a1);\\n");}
            if self.profile==79{s.push_str("let mapDx=dpdx(a1);let mapDy=dpdy(a1);\\n");}
            s
        }else if self.siri {''').replace('} if self.siri && self.vertex && indices.len()', '} if (self.siri||self.map) && self.vertex && indices.len()').replace('                    } if self.siri => {\n                        self.siri_gep', '''                    } if self.map=>{self.addresses[id.index()]=Some(self.map_gep(a.index(),indices)?);continue;}
                    I::Gep{base:Value::Arg(a),indices,..} if self.siri => {
                        self.siri_gep''')
# Specialization keeps inactive branches in IR. Keep the topological order
# check for cycles, but discard dead blocks before lowering any pointers.
s=s.replace('    let mut order = vec![];\n    for _ in 0..degree.len() {','''    let mut reachable=vec![false;degree.len()];
    if let Some(first)=reachable.first_mut(){*first=true;}
    let mut order = vec![];
    for _ in 0..degree.len() {''').replace('        order.push(BlockId::new(i as u32));\n        for dest in &edges[i] {','''        if reachable[i]{order.push(BlockId::new(i as u32));}
        for dest in &edges[i] {
            if reachable[i]{reachable[dest.index()]=true;}''')
p.write_text(s)
