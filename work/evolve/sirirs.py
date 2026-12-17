from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('use air::{','mod siri;\nuse air::{',1).replace('let kernel = profile >= FIRST_KERNEL;', 'let kernel = (FIRST_KERNEL..64).contains(&profile);\n    let siri = (64..74).contains(&profile);').replace('        FIRST_KERNEL.. => {','        64..=73 => siri::NAMES[profile-64],\n        FIRST_KERNEL.. => {').replace('let vertex = matches!(profile, 4 | 9 | 11);','let vertex = matches!(profile, 4 | 9 | 11) || siri && profile.is_multiple_of(2);').replace('    if kernel {\n        check_image','    if siri {siri::check(&e,profile)?;}else if kernel {\n        check_image').replace('        e: &e,\n        vertex,','        e: &e,\n        profile,siri,indexed:Default::default(),\n        vertex,').replace("struct Shader<'a> {","struct Shader<'a> {\n    profile:usize,siri:bool,indexed:std::collections::BTreeMap<usize,String>,")
s=s.replace('            Type::Int(8 | 16 | 32) => "u32",','            Type::Int(8 | 16 | 32) => "u32",\n            Type::Int(64) if self.siri => "u32",').replace('            Value::Arg(a)\n                if self.fixed','            Value::Arg(a) if self.siri && a.index()<13=>Ok(format!("a{}",a.index())),\n            Value::Arg(a)\n                if self.fixed',1).replace('            Value::Arg(a) if self.kernel && a.index() == 3','            Value::Arg(a) if self.siri=>siri::base(self.profile,a.index()),\n            Value::Arg(a) if self.kernel && a.index() == 3')
s=s.replace('            let w = format!("metalData[{}][{}]", p / 16, p % 16 / 4);','''            let w = match v {
                Value::Inst(id) if self.indexed.contains_key(&id.index())=>{
                    let expr=&self.indexed[&id.index()];
                    if expr.starts_with("geometry") {format!("{expr}{}u]",p/4)}
                    else if expr.starts_with("colors") {
                      let j=expr.trim_start_matches("colors[");
                      let index=format!("({j}{}u)",p/4);
                      format!("metalData[{index}/4u][{index}%4u]")
                    }else{format!("{expr}{}u][{}]",p/16,p%16/4)}
                }
                _=>format!("metalData[{}][{}]", p / 16, p % 16 / 4)
            };''')
s=s.replace('            A::Texture(t) if self.kernel =>', '''            A::Texture(t) if self.siri && matches!(t.op,TexOp::Sample{compare:false,..})=>return self.siri_sample(c),
            A::Texture(t) if self.kernel =>''').replace('                M::FMax =>','                M::Pow | M::Powr => "pow",M::Rsqrt=>"inverseSqrt",M::Cos=>"cos",M::Sin=>"sin",\n                M::FMax =>').replace('                self.sdf_distance(c.args[0])','                if self.siri{return Ok(format!("fwidth({})",self.val(c.args[0])?));}\n                self.sdf_distance(c.args[0])').replace('                    (Elem::F32, Elem::I32, NumKind::Unsigned)', '                    (Elem::F16,Elem::I1,NumKind::Unsigned)=>format!("select(0.0,1.0,{v})"),\n                    (Elem::F32, Elem::I32, NumKind::Unsigned)')
s=s.replace('let mut code = if self.kernel {','let mut code = if self.siri {siri::header(self.profile)?}else if self.kernel {')
at=s.index('                    // Specialization keeps inactive')
s=s[:at]+'''                    I::InsertValue{agg,val:part,indices} if self.siri&&self.vertex&&indices.len()==1=>{
                        let field=indices[0];
                        if let Value::Const(cid)=agg {
                            writeln!(code,"{dst}=AirVertex();").unwrap();
                            if let Some(Const::Aggregate(items))=self.e.module.consts().get(*cid).map(|c|&c.value){
                                for (i,c) in items.iter().enumerate(){
                                    writeln!(code,"{dst}.f{i}={};",self.literal(*c,0)?).unwrap();
                                }
                            }
                        }else{writeln!(code,"{dst}={};",val(agg)?).unwrap();}
                        writeln!(code,"{dst}.f{field}={};",val(part)?).unwrap();
                        continue;
                    }
                    I::Gep{base:Value::Arg(a),indices,..} if self.siri=>{
                        self.siri_gep(id,a.index(),indices)?;
                        continue;
                    }
'''+s[at:]
s=s.replace('                            BinOp::And\n', '''                            BinOp::Shl if self.siri=>"<<",
                            BinOp::LShr if self.siri=>">>",
                            BinOp::And if self.siri=>"&",
                            BinOp::And
''').replace('                    I::Cast {\n                        op: CastOp::ZExt,','''                    I::Cast{op:CastOp::ZExt,v} if self.siri && matches!(self.ty(self.e.module.value_ty(self.e.func,*v).ok_or("cast")?)?,Type::Int(16))=>val(v)?,
                    I::Cast {
                        op: CastOp::ZExt,''').replace('                            FloatPredicate::Olt =>', '                            FloatPredicate::Oge=>">=",\n                            FloatPredicate::Olt =>').replace('        } else if self.vertex {\n            "return AirVertex()', '        } else if self.profile==69 { "return 0.0;\\n}\\n" } else if self.vertex {\n            "return AirVertex()')
p.write_text(s)
