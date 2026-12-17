from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('Metal fragment ABI','Metal vertex and fragment ABI').replace('ENTRIES: [&str; 4]','ENTRIES: [&str; 5]').replace('    "glass_background_c_lpf",','    "glass_background_c_lpf",\n    "variable_blur_vert_lpf",')
s=s.replace('    check_abi(&e)?;', '''    let vertex=profile==4;
    if vertex {check_vertex(&e)?;}else{check_abi(&e)?;}''')
s=s.replace('        e: &e,','        e: &e,vertex,').replace("struct Shader<'a> {","struct Shader<'a> {\n    vertex:bool,")
s=s.replace('fn check_abi(e:', '''fn check_vertex(e:&air::Entry)->Result<()> {
    use ParamRole::*;
    if !matches!(e.ep.stage,air::abi::Stage::Vertex{patch:None})||e.ep.params.len()!=5||e.ep.outputs.len()!=3{return Err("vertex input");}
    for (i,p) in e.ep.params.iter().enumerate(){
        let ty=["float4","float2","float2","float4x4","float4"][i];
        let ok=match (&p.role,i){
            (VertexInput{location},0..=2)=>location.index==AbiInt::Const(i as u32),
            (Buffer(b),3|4)=>b.location.index==AbiInt::Const((i-1) as u32),
            _=>false,
        };
        if !ok||p.param!=i as u32||p.ty.name.as_ref().is_none_or(|n|n.to_string()!=ty){return Err("vertex binding");}
    }
    for (i,o) in e.ep.outputs.iter().enumerate(){
        if o.name.as_ref().is_none_or(|n|n.to_string()!=["position","texcoord0","texcoord1"][i]){return Err("varying");}
    }
    Ok(())
}
fn check_abi(e:''')
s=s.replace('            Value::Arg(a) if (5..=7)', '''            Value::Arg(a) if self.vertex&&a.index()==3=>Ok(Address{base:368,end:432}),
            Value::Arg(a) if self.vertex&&a.index()==4=>Ok(Address{base:432,end:464}),
            Value::Arg(a) if !self.vertex&&(5..=7)''')
s=s.replace('        let mut code = String::from(\n            "fn airGlass', '''        let mut code=if self.vertex{
            String::from("fn airVertex(a0:vec4f,a1:vec2f,a2:vec2f)->AirVertex {\\nvar pc=0u;var prev=0u;\\n")
        }else{String::from(
            "fn airGlass''').replace('        );\n        for (id, inst) in b.insts.iter()', '        )};\n        for (id, inst) in b.insts.iter()')
s=s.replace('                Type::Void | Type::Ptr { .. } => continue,','''                Type::Void | Type::Ptr { .. } => continue,
                Type::Struct{..} if self.vertex&&matches!(&inst.kind,I::InsertValue{..})=>"AirVertex".to_string(),''')
s=s.replace('                    I::Gep {','''                    I::InsertValue{agg,val:part,indices} if self.vertex&&indices.len()==1=>{
                        let field=["position","uv","sdf"].get(indices[0] as usize).ok_or("vertex field")?;
                        let before=if let Value::Const(cid)=agg {
                            if !matches!(self.e.module.consts().get(*cid).map(|c|&c.value),Some(Const::Undef|Const::Poison|Const::Null)){return Err("aggregate");}
                            "AirVertex()".to_owned()
                        }else{val(agg)?};
                        writeln!(code,"{dst}={before}; {dst}.{field}={};",val(part)?).unwrap();
                        continue;
                    }
                    I::Gep{base:Value::Arg(a),indices,..} if self.vertex=>{
                        let mut addr=self.addr(Value::Arg(*a))?;
                        let i=match (&**indices,a.index()){
                            ([z,f,i],3) if self.index(*z)?==0&&self.index(*f)?==0=>self.index(*i)?,
                            ([i],4)=>self.index(*i)?,
                            _=>return Err("matrix addressing")
                        };
                        if i>=(addr.end-addr.base)/16{return Err("matrix bounds");}
                        addr.base+=i*16;
                        self.addresses[id.index()]=Some(addr);continue;
                    }
                    I::Gep {''')
s=s.replace('code.push_str("return vec4f(0);\\n}\\n");','code.push_str(if self.vertex{"return AirVertex();\\n}\\n"}else{"return vec4f(0);\\n}\\n"});').replace('translate(&[], 4)','translate(&[], 5)')
p.write_text(s)
