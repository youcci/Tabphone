from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text().replace('a constrained, read-only Metal vertex and fragment ABI','selected Metal vertex, fragment and image compute functions')
s=s.replace('[&str; 9]', '[&str; 10]').replace('    "luma_boost_lph",','    "luma_boost_lph",\n    "D8F18H",')
s=s.replace('let direct = profile >= 4;', 'let kernel = profile == 13;\n    let direct = profile >= 4;')
s=s.replace('11 | 12 if params.is_empty()', '11..=13 if params.is_empty()')
s=s.replace('    if luma {\n        check_luma', '    if kernel {\n        check_image(&e)?;\n    } else if luma {\n        check_luma')
s=s.replace('b.blocks.len() > 128', 'b.blocks.len() > if kernel { 192 } else { 128 }')
s=s.replace('        luma,\n        layout,', '        luma,\n        kernel,\n        layout,')
s=s.replace('    luma: bool,', '    luma: bool,\n    kernel: bool,')
s=s.replace('fn check_luma(','''// Only kernels indexed by the global pixel coordinate can be dispatched
// with a different WebGPU workgroup shape.
fn check_image(e: &air::Entry) -> Result<()> {
    use air::abi::{Builtin,Stage};
    let types=["texture2d<float, write>", "texture2d<float, sample>", "sampler", "Params_t", "ushort2"];
    if !matches!(e.ep.stage, Stage::Kernel{..}) || e.ep.params.len()!=5 || !e.ep.outputs.is_empty(){
        return Err("image kernel");
    }
    for (i,p) in e.ep.params.iter().enumerate(){
        let ok=match (i,&p.role) {
            (0|1, ParamRole::Texture(t))=>t.location.index==AbiInt::Const(i as u32),
            (2, ParamRole::Sampler{location})=>location.index==AbiInt::Const(0),
            (3, ParamRole::Buffer(b))=>b.location.index==AbiInt::Const(0)&&p.ty.size==Some(128),
            (4, ParamRole::Builtin(Builtin::ThreadPositionInGrid))=>true,
            _=>false,
        };
        if !ok||p.param!=i as u32||p.ty.name.as_ref().is_none_or(|t|t.to_string()!=types[i]){
            return Err("image kernel slot");
        }
    }
    Ok(())
}

fn check_luma(''')
s=s.replace('            Value::Arg(a) if self.luma && !self.vertex && a.index() == 5', '''            Value::Arg(a) if self.kernel && a.index()==4 => Ok("a4".into()),
            Value::Arg(_) if self.kernel => Err("kernel argument"),
            Value::Arg(a) if self.luma && !self.vertex && a.index() == 5''')
s=s.replace('            Value::Arg(a) if self.fixed && self.vertex && a.index() == 5', '''            Value::Arg(a) if self.kernel && a.index()==3 => Ok(Address {base:0,end:128}),
            Value::Arg(a) if self.fixed && self.vertex && a.index() == 5''')
s=s.replace('            Type::Half => 2,','            Type::Half | Type::Int(16) => 2,')
s=s.replace('                Type::Int(8) => format!', '                Type::Int(16) => format!("(({w} >> {}u) & 65535u)", (p % 4) * 8),\n                Type::Int(8) => format!')
s=s.replace('        let fun = match op {','''        let fun = match op {
            A::Texture(t) if self.kernel => match t.op {
                TexOp::Write=>{
                    let [Value::Arg(dst), xy, color, level, _]=&*c.args else {return Err("image write")};
                    if dst.index()!=0||self.index(*level)?!=0{return Err("image output")}
                    return Ok(format!("textureStore(destination,{}, {})",self.val(*xy)?,self.val(*color)?));
                }
                TexOp::Sample{compare:false,offset:true,lod:LodMode::Bias}=>{
                    let [Value::Arg(tex),Value::Arg(sam),uv,_,offset,_,_,_,_]=&*c.args else{return Err("image sample")};
                    if tex.index()!=1||sam.index()!=2||self.index(*offset)?!=0{return Err("image source")}
                    return Ok(format!("sampleSource({})",self.val(*uv)?));
                }
                _=>return Err("image texture op"),
            },
            A::Convert(d) if self.kernel&&d.src.elem==Elem::I16 && d.src_kind==air::intrinsics::NumKind::Unsigned && c.args.len()==1 && !d.saturate =>{
                let v=self.val(c.args[0])?;
                return match (d.dst.elem,d.dst.lanes,d.src.lanes) {
                    (Elem::I32,2,2)=>Ok(v),
                    (Elem::F32,1,1)=>Ok(format!("f32({v})")),
                    _=>Err("image conversion"),
                };
            }''')
s=s.replace('                M::Dot => "dot",', '                M::Dot => "dot",\n                M::Floor => "floor",\n                M::Fract => "fract",')
s=s.replace('let mut code = if self.luma && self.vertex', '''let mut code = if self.kernel {
            String::from("fn airImage(a4:vec2u){\\nvar pc=0u;var prev=0u;\\n")
        }else if self.luma && self.vertex''')
s=s.replace('                    I::Ret(Some(v)) =>', '''                    I::Ret(None) if self.kernel=>"return".to_string(),
                    I::Ret(Some(v)) =>''')
s=s.replace('                    I::BinOp { op, a, b, .. } => bin(','''                    I::BinOp {op:BinOp::Add,a,b,..} if self.kernel && matches!(self.shape(inst.ty)?,(Type::Int(16),2)) => format!("({} & vec2u(65535u))",bin("+",a,b)?),
                    I::BinOp { op, a, b, .. } => bin(''')
s=s.replace('                        pred: IntPredicate::Ne,','''                        pred: IntPredicate::Ult,
                        a,b,
                    }=>bin("<",a,b)?,
                    I::ICmp{
                        pred: IntPredicate::Ne,''')
s=s.replace('code.push_str(if self.vertex {','code.push_str(if self.kernel { "}\\n" }else if self.vertex {').replace('InstKind::Ret(Some(_)) => {}','InstKind::Ret(_) => {}')
p.write_text(s)
