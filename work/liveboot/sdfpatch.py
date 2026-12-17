from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text().replace('mod siri;', 'mod sdf;\nmod siri;')
s=s.replace('    let kernel = (FIRST_KERNEL','    // 118..138 evaluate the signed distance field in the shader.\n    let kernel = (FIRST_KERNEL',1)
s=s.replace('        114..=117 if params','        118..=137 if params.is_empty() => sdf::NAMES[profile - 118],\n        114..=117 if params')
s=s.replace('| 92 | 96)', '| 92 | 96 | 118 | 128)')
s=s.replace('    if (114..=117).contains(&profile) {','    if (118..=137).contains(&profile) {\n        sdf::check(&e, profile)?;\n    } else if (114..=117).contains(&profile) {')
s=s.replace('    let max_insts = if (101','    let max_insts = if (118..=137).contains(&profile){3584}else if (101')
s=s.replace("check_vertex(&e)?;", "check_vertex(&e,false)?;").replace("fn check_vertex(e: &air::Entry)","fn check_vertex(e: &air::Entry, analytic:bool)")
s=s.replace('n.to_string() != ["position", "texcoord0", "texcoord1"][i]', 'n.to_string() != if analytic {["position","sdf_uv","src_uv"][i]}else{["position", "texcoord0", "texcoord1"][i]}')
s=s.replace('            Value::Arg(a) if (114..=117)', '            Value::Arg(a) if !self.vertex && (118..=137).contains(&self.profile)=>sdf::base(self.profile,a.index()),\n            Value::Arg(a) if (114..=117)')
s=s.replace('        let fun = match op {','''        let fun = match op {
            A::Math(m) if self.profile>=118 && matches!(m.f,M::Abs(air::intrinsics::Sign::Signed)) && c.args.len()==1=>{
                return Ok(format!("u32(abs(bitcast<i32>({})))",self.val(c.args[0])?));
            }
            A::Convert(d) if self.profile>=118 && d.src.elem==Elem::F32 && d.dst.elem==Elem::I32
                && d.dst_kind==air::intrinsics::NumKind::Signed && d.src.lanes==1 && d.dst.lanes==1 && !d.saturate && c.args.len()==1=>{
                return Ok(format!("bitcast<u32>(i32({}))",self.val(c.args[0])?));
            }''',1)
s=s.replace('matches!(self.profile, 97..=104 | 110)', 'matches!(self.profile, 97..=104 | 110 | 119..=127)')
s=s.replace('if matches!(self.profile, 109 | 110)\n                    && tex.index()', 'if matches!(self.profile, 109 | 110 | 127 | 137)\n                    && tex.index()')
s=s.replace('108..=110 | 112) {\n            self.glass_loops','108..=110 | 112 | 119..=137) {\n            self.glass_loops')
s=s.replace('108..=110)\n                                    && matches!(self.ty(inst.ty)?','108..=110 | 119..=137)\n                                    && matches!(self.ty(inst.ty)?')
s=s.replace('                    I::Br { dest, .. } => format!', '''                    I::Call(c) if self.profile>=118 && matches!(&c.callee, Callee::Air{op:A::Derivative(d),..} if d.op==DerivativeOp::Fwidth) => {
                        // Distance is produced by different branches for each shape. Rejoin
                        // the quad before taking the derivative, outside the PC condition.
                        let [a]=&*c.args else {return Err("SDF derivative");};
                        let w=format!("fwidth({})",val(a)?);
                        let expr=if matches!(self.shape(inst.ty)?.0,Type::Half){format!("quantizeToF16({w})")}else{w};
                        writeln!(code,"}} {dst}={expr}; if(pc=={idx}u){{").unwrap();
                        continue;
                    }
                    I::ICmp {pred:pred @ (IntPredicate::Sgt|IntPredicate::Slt),a,b} if self.profile>=118=>{
                        let op=if *pred==IntPredicate::Sgt{">"}else{"<"};
                        format!("(bitcast<i32>({}) {op} bitcast<i32>({}))",val(a)?,val(b)?)
                    }
                    I::Gep{base:Value::Arg(a),indices,..} if matches!(self.profile,127|137)&&a.index()==4&&indices.len()==3 && indices.iter().all(|i|self.index(*i)==Ok(0))=>{
                        self.addresses[id.index()]=Some(self.addr(Value::Arg(*a))?); continue;
                    }
                    I::Br { dest, .. } => format!''')
s=s.replace('                            BinOp::And if self.profile == 112','                            BinOp::Or if self.profile>=118 => "|",\n                            BinOp::And if self.profile == 112')
p.write_text(s)
