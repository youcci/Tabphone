from pathlib import Path
src=Path('vgpu/no-fixed/lib.rs').read_text()
s=src.replace('ENTRIES: [&str; 5]', 'ENTRIES: [&str; 7]').replace('    "variable_blur_vert_lpf",', '''    "variable_blur_vert_lpf",
    "fixed_vert_lph_spc",
    "fixed_frag_lph_cph",''')
a=s.index('    // 0..4')
b=s.index('    let name = *ENTRIES')
s=s[:a]+'''    specialized(bytes,profile,&[])
}

// RGFX v3 FunctionConstant records have 32 bytes of storage, but AIR
// expects exactly the packed value. Retain the guest indices and types.
fn constants(data:&[u8])->Result<std::collections::BTreeMap<u32,air::ConstValue>>{
    if !data.len().is_multiple_of(40)||data.len()>128*40{return Err("constant table");}
    let mut out=std::collections::BTreeMap::new();
    for row in data.chunks_exact(40){
        let index=u32::from_le_bytes(row[..4].try_into().unwrap());
        let raw=u32::from_le_bytes(row[4..8].try_into().unwrap());
        let ty=air::metal::DataType::try_from(raw).map_err(|_|"constant type")?;
        let (base,size)=[(3,4),(16,2),(29,4),(33,4),(37,2),(41,2),(45,1),(49,1),(53,1),(81,8),(85,8)]
           .into_iter().find(|&(base,_)|raw>=base&&raw<base+4).ok_or("constant type")?;
        let n=(raw-base+1)*size;
        let bytes=row[8..8+n as usize].into();
        if out.insert(index,air::ConstValue{ty,bytes}).is_some(){return Err("duplicate constant");}
    }
    Ok(out)
}

fn specialized(bytes:&[u8],profile:usize,params:&[u8])->Result<String>{
    // Profiles 0..4 use reconstructed backdrops, 4..9 bind the guest's
    // glass inputs, and 9 and 10 specialize the fixed-function color pair.
    let direct=profile>=4;
    let fixed=matches!(profile,9|10);
    let entry=match profile{0..=4=>profile,5..=8=>profile-5,9|10 if !params.is_empty()=>profile-4,_=>return Err("profile")};
    let constants=constants(params)?;
'''+s[b:]
s=s.replace('            entry: f.name.to_string(),','            entry: f.name.to_string(),\n            constants,')
s=s.replace('let vertex = profile == 4;\n    if vertex {','let vertex=matches!(profile,4|9);\n    if fixed {check_fixed(&e,vertex)?;} else if vertex {')
s=s.replace('        direct,\n        layout,','        direct,\n        fixed,\n        layout,').replace('    direct: bool,','    direct: bool,\n    fixed:bool,')
s=s.replace('fn check_vertex(','''fn check_fixed(e:&air::Entry,vertex:bool)->Result<()> {
    use air::abi::{Stage,OutputRole,Interpolation,Sampling};
    use ParamRole::*;
    let outputs=&e.ep.outputs;
    if vertex {
        if !matches!(e.ep.stage,Stage::Vertex{patch:None})||outputs.len()!=2||
           outputs[0].field!=0||!matches!(outputs[0].role,OutputRole::Position{..})||
           outputs[1].field!=12||outputs[1].name.as_ref().is_none_or(|n|n.to_string()!="color_lin")||
           e.ep.params.len()!=5 {return Err("fixed vertex outputs");}
        for (i,p) in e.ep.params.iter().enumerate(){
            let role=match (&p.role,i){
                (VertexInput{location},0..=3)=>location.index==AbiInt::Const(i as u32),
                (Buffer(b),4)=>b.location.index==AbiInt::Const(2)&&b.buffer_size==Some(64),
                _=>false,
            };
            if !role||p.param!=[0,2,3,4,5][i]||p.ty.name.as_ref().is_none_or(|n|n.to_string()!=["float4","float2","float2","half4","float4x4"][i]){return Err("fixed vertex binding");}
        }
    }else{
        if !matches!(e.ep.stage,Stage::Fragment{..})||outputs.len()!=1||outputs[0].field!=0||
           !matches!(outputs[0].role,OutputRole::RenderTarget{attachment:AbiInt::Const(0),index:0,raster_order_group:None}){return Err("fixed attachments");}
        let mut color=false;
        for p in &e.ep.params{
            match (&p.role,p.param){
                (FragmentInput(v),10) if matches!(v.interpolation,Interpolation::Smooth{sampling:Sampling::Center,perspective:false})&&p.name.as_ref().is_some_and(|n|n.to_string()=="color_lin")=>color=true,
                (Builtin(_),0|11)|(Buffer(_),14)=>{},
                _=>return Err("fixed fragment binding"),
            }
        }
        if !color{return Err("fixed varying");}
    }
    Ok(())
}

fn check_vertex(''')
s=s.replace('            Value::Arg(a) if a.index() < 3', '''            Value::Arg(a) if self.fixed&&((self.vertex&&matches!(a.index(),0|2|3|4))||(!self.vertex&&a.index()==10))=>Ok(format!("a{}",a.index())),
            Value::Arg(_) if self.fixed=>Err("fixed argument"),
            Value::Arg(a) if a.index() < 3''')
s=s.replace('            Value::Arg(a) if self.vertex && a.index() == 3', '''            Value::Arg(a) if self.fixed&&self.vertex&&a.index()==5=>Ok(Address{base:368,end:432}),
            Value::Arg(_) if self.fixed=>Err("fixed address"),
            Value::Arg(a) if self.vertex && a.index() == 3''')
s=s.replace('        let mut code = if self.vertex {','''        let mut code = if self.fixed&&self.vertex{
            String::from("fn airVertex(a0:vec4f,a2:vec2f,a3:vec2f,a4:vec4f)->AirVertex {\\nvar pc=0u;var prev=0u;\\n")
        }else if self.fixed {
            String::from("fn airColor(a10:vec4f)->vec4f {\\nvar pc=0u;var prev=0u;\\n")
        }else if self.vertex {''')
s=s.replace('                Type::Struct { .. } if matches!(&inst.kind, I::Call(_))', '''                Type::Struct{..} if self.fixed&&matches!(&inst.kind,I::InsertValue{..})=>"vec4f".to_string(),
                Type::Struct { .. } if matches!(&inst.kind, I::Call(_))''')
s=s.replace('                    I::InsertValue {\n                        agg,','''                    // Specialization keeps inactive fields in the packed
                    // aggregate. Only export the validated live locations.
                    I::InsertValue{agg,val:part,indices} if self.fixed&&indices.len()==1=>{
                       let field=indices[0];
                       if self.vertex {
                           let before=if matches!(agg,Value::Const(_)){"AirVertex()".to_owned()}else{val(agg)?};
                           writeln!(code,"{dst}={before};").unwrap();
                           let active=match field{0=>"position",12=>"color",_=>continue};
                           writeln!(code,"{dst}.{active}={};",val(part)?).unwrap();
                       }else{
                           let value=if field==0{val(part)?}else{val(agg)?};
                           writeln!(code,"{dst}={value};").unwrap();
                       }
                       continue;
                    }
                    I::Call(c) if self.fixed&&matches!(&c.callee,Callee::Air{op:A::Texture(t),..} if matches!(t.op,TexOp::GetNull))=>continue,
                    I::InsertValue {
                        agg,''')
s=s.replace('([z, f, i], 3) if', '([z, f, i], 3|5) if')
s=s.replace('    let mut out = OUTPUT.lock().unwrap();\n    match translate(&INPUT.lock().unwrap(), profile) {','''    compile_with_constants(profile,0)
}
#[unsafe(no_mangle)]
pub extern "C" fn compile_with_constants(profile:usize,constant_len:usize)->i32{
    let mut out = OUTPUT.lock().unwrap();
    let input=INPUT.lock().unwrap();
    if constant_len>input.len(){out.clear();return 0;}
    let (library,params)=input.split_at(input.len()-constant_len);
    match specialized(library,profile,params) {''')
s=s.replace('    fn rejects_bad_libraries() {','''    fn constant_tables_use_packed_metal_types() {
      let mut data=[0u8;80];
      data[4]=50;
      data[8]=7;
      data[9]=42;
      data[44]=53;
      assert!(constants(&data).is_err());
      data[40]=1;
      let c=constants(&data).unwrap();
      assert_eq!(&*c[&0].bytes,&[7,42]);
      assert_eq!(&*c[&1].bytes,&[0]);
      assert!(constants(&data[1..]).is_err());
    }
    #[test]
    fn rejects_bad_libraries() {''')
Path('metal-bridge/src/lib.rs').write_text(s)
