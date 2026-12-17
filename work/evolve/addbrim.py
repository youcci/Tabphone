from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('mod blur;', 'mod blur;\nmod brim;').replace('        96..=110 if params', '''        111..=113 if params.is_empty()=>brim::NAMES[profile-111],
        96..=110 if params''').replace('    if blur {\n        blur::check', '''    if (111..=113).contains(&profile) {
        brim::check(&e,profile)?;
    }else if blur {
        blur::check''').replace('            Value::Arg(a) if self.map => maps::base', '''            Value::Arg(a) if (111..=113).contains(&self.profile)=>brim::base(self.profile,a.index()),
            Value::Arg(a) if self.map => maps::base''')
s=s.replace('            A::Texture(t) if matches!(self.profile, 81', '''            A::Texture(t) if (111..=113).contains(&self.profile) && !matches!(t.op,TexOp::Query(_))=>return self.brim_sample(c,t.op),
            A::Convert(d) if (111..=113).contains(&self.profile)&&c.args.len()==1&&!d.saturate=>{
                let v=self.val(c.args[0])?;
                return Ok(match (d.dst.elem,d.dst.lanes,d.src.elem,d.src.lanes) {
                    (Elem::I32,2,Elem::F32,2)=>format!("vec2u({v})"),
                    (Elem::I32,1,Elem::F16,1)=>format!("u32({v})"),
                    (Elem::F32,2,Elem::I32,2)=>format!("vec2f({v})"),
                    (Elem::F32,1,Elem::I32,1)=>format!("f32({v})"),
                    (Elem::I1,1,Elem::F32,1)=>format!("(u32({v})&1u)!=0u"),
                    _=>return Err("brim convert")
                });
            }
            A::Texture(t) if matches!(self.profile, 81''')
s=s.replace('let mut code = if self.map {','''let mut code = if (111..=113).contains(&self.profile) {
            let a=if self.profile==111{"vec4f"}else{"vec2f"};
            let ret=if self.profile==113{"vec4f"}else{"vec2u"};
            format!("fn airBrim(a0:vec4f,a1:{a},a2:vec2f)->{ret} {{\\nvar pc=0u;var prev=0u;\\n")
        }else if self.map {''')
s=s.replace('if self.fixed && matches!(&inst.kind, I::InsertValue', 'if (self.fixed||self.profile==113) && matches!(&inst.kind, I::InsertValue')
s=s.replace('                Type::Struct { .. } if matches!(&inst.kind, I::Call(_)) =>', '''                Type::Struct { .. } if matches!(self.profile,112|113)&&matches!(&inst.kind,I::Call(c) if matches!(c.args.first(),Some(Value::Arg(a)) if a.index()==3))=>"vec4u".to_string(),
                Type::Struct { .. } if matches!(&inst.kind, I::Call(_)) =>''')
s=s.replace('                let expr = match &inst.kind {', '''                let expr = match &inst.kind {
                    I::Call(c) if matches!(self.profile,112|113)&&matches!(&c.callee,Callee::Air{op:A::Sampler(_),..})&&c.args.is_empty()=>continue,
                    // The second output is write-masked by the pipeline.
                    I::InsertValue{agg,val:part,indices} if self.profile==113=>{
                        let v=match &**indices{[0]=>val(part)?,[1]=>val(agg)?,_=>return Err("outline output")};
                        writeln!(code,"{dst}={v};").unwrap();
                        continue;
                    }
                    I::Cast{op:CastOp::Bitcast,v} if self.profile==112 && matches!(self.ty(inst.ty)?,Type::Int(16))=>format!("(pack2x16float(vec2f({},0.0))&65535u)",val(v)?),
                    I::FCmp{pred:FloatPredicate::Ult,a,b,..} if self.profile==113=>format!("!{}",bin(">=",a,b)?),''')
s=s.replace('                            FloatPredicate::Oge =>', '                            FloatPredicate::Ole => "<=",\n                            FloatPredicate::Oge =>')
s=s.replace('                            BinOp::Shl if self.siri', '''                            BinOp::And if self.profile==112=>"&",
                            BinOp::Add if self.profile==112=>"+",
                            BinOp::Mul if self.profile==112=>"*",
                            BinOp::Sub if self.profile==112=>"-",
                            BinOp::Xor if self.profile==113 && matches!(self.ty(inst.ty)?,Type::Int(1))=>"!=",
                            BinOp::Shl if self.siri''')
s=s.replace('        } else if self.profile == 69 {','''        } else if matches!(self.profile,111|112) {
            "return vec2u();\\n}\\n"
        } else if self.profile == 69 {''')
s=s.replace('        let mut loops: Vec<(BlockId, BlockId, usize)>', '''        // Brim searches a 3x3 neighborhood with nested counters -1,0,1.
        let jump=self.profile==112;
        let mut loops: Vec<(BlockId, BlockId, usize)>''')
s=s.replace('            let n = self.index(*limit)?;', '''            let n = self.index(*limit)?;
            let initial=if jump{u32::MAX as usize}else{0};
            if jump && n!=2{return Err("jump bound")}''').replace('                || !matches!(n, 3 | 4)', '                || (!jump && !matches!(n, 3 | 4))').replace('self.index(*v) == Ok(0)', 'self.index(*v) == Ok(initial)').replace('loops.push((from, *f, n));','loops.push((from, *f, if jump {3}else{n}));')
s=s.replace('let loops = if matches!(self.profile, 102 | 104 | 106 | 108..=110)', 'let loops = if matches!(self.profile, 102 | 104 | 106 | 108..=110 |112)')
s=s.replace('        for &(from, to, _) in &loops {','''        if self.profile==112 && (blocks.iter().map(|b|b.index()).ne([0,1,4,5,6,3,2]) ||
          loops.iter().map(|(from,to,_)|(from.index(),to.index())).ne([(3,1),(6,4)])){return Err("jump loops")}
        for &(from, to, _) in &loops {
            if self.profile==112{continue;}''')
s=s.replace('writeln!(code, "for(var tap=0u;tap<{bound}u;tap++){{").unwrap();','''let i=block.index();
                writeln!(code, "for(var tap{i}=0u;tap{i}<{bound}u;tap{i}++){{").unwrap();''')
p.write_text(s)
