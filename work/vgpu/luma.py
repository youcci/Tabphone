from pathlib import Path
src=Path('vgpu/fixed-two/lib.rs').read_text()
s=src.replace('ENTRIES: [&str; 7]','ENTRIES: [&str; 9]').replace('    "fixed_frag_lph_cph",','    "fixed_frag_lph_cph",\n    "std_vert1_lph",\n    "luma_boost_lph",')
s=s.replace('    let entry = match profile {','    let luma=matches!(profile,11|12);\n    let entry = match profile {').replace('        9 | 10 if !params.is_empty() => profile - 4,', '        9 | 10 if !params.is_empty() => profile - 4,\n        11|12 if params.is_empty()=>profile-4,')
s=s.replace('let vertex = matches!(profile, 4 | 9);','let vertex=matches!(profile,4|9|11);')
s=s.replace('    if fixed {\n        check_fixed', '    if luma {check_luma(&e,vertex)?;} else if fixed {\n        check_fixed').replace('        textured,\n        layout,','        textured,\n        luma,\n        layout,').replace('    textured: bool,\n    e:', '    textured: bool,\n    luma:bool,\n    e:')
s=s.replace('fn check_fixed(', '''fn check_luma(e:&air::Entry,vertex:bool)->Result<()> {
    use ParamRole::*;
    use air::abi::{Stage,OutputRole};
    if vertex{
        if !matches!(e.ep.stage,Stage::Vertex{patch:None})||e.ep.params.len()!=5||e.ep.outputs.len()!=3{return Err("luma vertex");}
    }else if !matches!(e.ep.stage,Stage::Fragment{..})||e.ep.params.len()!=6||e.ep.outputs.len()!=1||
        !matches!(e.ep.outputs[0].role,OutputRole::RenderTarget{attachment:AbiInt::Const(0),index:0,..}){
        return Err("luma fragment");
    }
    for (i,p) in e.ep.params.iter().enumerate(){
        let ok=match(vertex,i,&p.role){
           (true,0..=2,VertexInput{location})=>location.index==AbiInt::Const([0,1,3][i]),
           (true,3|4,Buffer(b))=>b.location.index==AbiInt::Const(i as u32-1),
           (false,0,Builtin(_))|(false,1|2,FragmentInput(_))=>true,
           (false,3,Texture(t))=>t.location.index==AbiInt::Const(3),
           (false,4,Buffer(b))=>b.location.index==AbiInt::Const(1)&&b.buffer_size==Some(6),
           (false,5,ColorInput{index:AbiInt::Const(0),raster_order_group:None})=>true,
           _=>false,
        };
        if !ok||p.param!=i as u32{return Err("luma slot");}
    }
    Ok(())
}

fn check_fixed(''')
s=s.replace('            Value::Arg(_) if self.fixed => Err("fixed argument"),','''            Value::Arg(_) if self.fixed => Err("fixed argument"),
            Value::Arg(a) if self.luma&&!self.vertex&&a.index()==5=>Ok("a5".into()),''')
s=s.replace('            Value::Arg(_) if self.fixed => Err("fixed address"),','''            Value::Arg(_) if self.fixed => Err("fixed address"),
            Value::Arg(a) if self.luma&&!self.vertex&&a.index()==4=>Ok(Address{base:0,end:6}),''')
s=s.replace('            A::BoolReduce(r)', '''            A::Texture(t) if self.luma&&matches!(t.op,TexOp::Sample{compare:false,offset:true,lod:LodMode::Bias})=>{
                let [Value::Arg(tex),Value::Const(_),uv,_,offset,_,_,_,_]=&*c.args else{return Err("luma sample");};
                if tex.index()!=3||self.index(*offset)?!=0{return Err("luma lookup");}
                // The LUT binding is restricted to a single mip level.
                return Ok(format!("quantizeToF16(textureSampleLevel(lumaTable,linearFilter,{},0.0))",self.val(*uv)?));
            }
            A::BoolReduce(r)''')
s=s.replace('        let mut code = if self.fixed && self.vertex {','''        let mut code = if self.luma&&self.vertex{
           String::from("fn airVertex(a0:vec4f,a1:vec2f,a2:vec4f)->AirVertex {\\nvar pc=0u;var prev=0u;\\n")
        }else if self.luma{
           String::from("fn airLuma(a0:vec4f,a1:vec4f,a2:vec2f,a5:vec4f)->vec4f {\\nvar pc=0u;var prev=0u;\\n")
        }else if self.fixed && self.vertex {''').replace('let field = ["position", "uv", "sdf"]','let fields=if self.luma {["position","color","uv"]}else{["position", "uv", "sdf"]};\n                        let field = fields')
Path('metal-bridge/src/lib.rs').write_text(s)
