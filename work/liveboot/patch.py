from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text().replace('mod maps;', 'mod maps;\nmod material;')
s=s.replace('    let kernel = (FIRST_KERNEL','    // 114..118 translate the Home indicator and variable blur passes.\n    let kernel = (FIRST_KERNEL',1)
s=s.replace('        111..=113 if params','        114..=117 if params.is_empty() => material::NAMES[profile - 114],\n        111..=113 if params')
s=s.replace('    if (111..=113).contains(&profile) {','    if (114..=117).contains(&profile) {\n        material::check(&e, profile)?;\n    } else if (111..=113).contains(&profile) {')
s=s.replace('            Value::Arg(a) if (111..=113)', '            Value::Arg(a) if (114..=117).contains(&self.profile) => material::base(self.profile, a.index()),\n            Value::Arg(a) if (111..=113)')
s=s.replace('        let fun = match op {','''        let fun = match op {
            A::Texture(t) if (114..=117).contains(&self.profile) => return self.material_sample(c,t.op),
            A::Math(m) if self.profile==117 && matches!(m.f,M::IMin(air::intrinsics::NumKind::Unsigned)) => "min",
            A::Convert(d) if matches!(self.profile,114|117) && !d.saturate && c.args.len()==1 && d.src.lanes==d.dst.lanes => {
                let v=self.val(c.args[0])?;
                return Ok(match (d.src.elem,d.dst.elem,d.dst.lanes){
                    (Elem::I1,Elem::F16,3)=>format!("select(vec3f(0),vec3f(1),{v})"),
                    (Elem::F32,Elem::I32,1) if d.dst_kind==air::intrinsics::NumKind::Unsigned=>format!("u32({v})"),
                    (Elem::I32,Elem::F32,1) if d.src_kind==air::intrinsics::NumKind::Unsigned=>format!("f32({v})"),
                    (Elem::F32,Elem::I1,1)=>format!("(u32({v})&1u)!=0u"),
                    (Elem::F16,Elem::F32,2)|(Elem::F32,Elem::F16,2)=>v,
                    _=>return Err("material conversion"),
                });
            }''',1)
s=s.replace('let mut code = if (111..=113)',r'''let mut code = if (114..=117).contains(&self.profile){
            let args=match self.profile {
                114=>"a0:vec4f,a1:vec4f,a2:vec2f",
                117=>"a0:vec4f,a1:vec2f,a2:vec2f",
                _=>"a0:vec4f,a1:vec2f"
            };
            let grad=if self.profile==117 {"let maskDx=dpdx(a2);let maskDy=dpdy(a2);"}else{""};
            format!("fn airMaterial({args})->vec4f {{\\n{grad}var pc=0u;var prev=0u;\\n")
        }else if (111..=113)''')
s=s.replace('BinOp::Add if self.profile == 112','BinOp::Add if matches!(self.profile,112|117)')
p.write_text(s)
