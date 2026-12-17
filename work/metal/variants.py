from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('M,TexOp','M,TexOp,Query,LodMode')
s=s.replace('pub fn translate(bytes:&[u8])->Result<String>{','''const ENTRIES:[&str;4]=["glass_background_r_lpf","glass_background_minimal_lpf","glass_background_cr_lpf","glass_background_c_lpf"];
pub fn translate(bytes:&[u8],profile:usize)->Result<String>{
 let name=*ENTRIES.get(profile).ok_or("profile")?;''').replace('f.name=="glass_background_r_lpf"','f.name==name')
s=s.replace(' if e.ep.params.len()!=8',''' if !matches!(e.ep.stage,air::abi::Stage::Fragment{..}){return Err("stage");}
 if e.ep.params.len()!=8''')
s=s.replace(' let ok=match (&p.role,i){',''' let names=["position","texcoord0","texcoord1","source_texture","sdf_texture","u","u_ext","edr_scale"];
 let types=["float4","float2","float2","texture2d<float, sample>","texture2d<float, sample>","GlassBackgroundUniforms","GlassBackgroundUniformsExt","float"];
 if p.name.as_ref().is_none_or(|n|n.to_string()!=names[i])||p.ty.name.as_ref().is_none_or(|t|t.to_string()!=types[i]){return Err("argument type");}
 let ok=match (&p.role,i){''')
s=s.replace(' A::Texture(t) if matches!(t.op,TexOp::Sample{compare:false,..})=>{',''' A::Texture(t) if matches!(t.op,TexOp::Query(Query::Width|Query::Height))=>{
 let [Value::Arg(tex),level]=&*c.args else{return Err("dimensions ABI")};
 if tex.index()!=3||self.index(*level)?!=0{return Err("dimensions index");}
 // The reconstructed source uses normalized full-panel coordinates.
 return Ok(if matches!(t.op,TexOp::Query(Query::Width)){"u32(g.screen.x)"}else{"u32(g.screen.y)"}.to_string());
 }
 A::Texture(t) if matches!(t.op,TexOp::Sample{compare:false,offset:true,..})=>{''')
s=s.replace('return match (tex.index(),self.index(*mode)?){','''if !matches!((tex.index(),t.op),(3,TexOp::Sample{lod:LodMode::Level,..})|(4,TexOp::Sample{lod:LodMode::Bias,..})){return Err("sampler");}
 return match (tex.index(),self.index(*mode)?){''')
s=s.replace(' I::FCmp{pred,a,b,..}=>bin(match pred',''' I::Cast{op:CastOp::ZExt,v} if matches!(self.ty(self.e.module.value_ty(self.e.func,*v).ok_or("cast")?)?,Type::Int(8))=>val(v)?,
 I::FCmp{pred:FloatPredicate::Uge,a,b,..}=>format!("!{}",bin("<",a,b)?),
 I::FCmp{pred:FloatPredicate::Ule,a,b,..}=>format!("!{}",bin(">",a,b)?),
 I::FCmp{pred,a,b,..}=>bin(match pred''')
s=s.replace('fn compile()->i32','fn compile(profile:usize)->i32').replace('match translate(&INPUT.lock().unwrap())','match translate(&INPUT.lock().unwrap(),profile)')
p.write_text(s)
p=Path('metal-bridge/examples/translate.rs')
p.write_text(p.read_text().replace(' println!', ' for i in 0..4{println!').replace('translate(&bytes).map(|s|s.len()));','translate(&bytes,i).map(|s|s.len()));}'))
