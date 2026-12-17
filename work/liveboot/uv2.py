from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text()
s=s.replace("let color_slot = if textured { 2 } else { 1 };","""let dual=textured&&outputs.get(2).is_some_and(|o|o.field==9&&o.name.as_ref().is_some_and(|n|n.to_string()=="texcoord1A_lin"));
        let color_slot = if dual{3}else if textured { 2 } else { 1 };""").replace("e.ep.params.len() != 4 + color_slot","e.ep.params.len() != 5 + usize::from(textured)")
s=s.replace("                (FragmentInput(v), 6)", """                (FragmentInput(v),7) if textured&&matches!(v.interpolation,Interpolation::Smooth{sampling:Sampling::Center,perspective:false})&&p.name.as_ref().is_some_and(|n|n.to_string()=="texcoord1A_lin")=>{},
                (FragmentInput(v), 6)""",1)
s=s.replace("(self.textured && a.index() == 6)", "(self.textured && matches!(a.index(),6|7))").replace("                end: 448,", "                end: 464,",1)
s=s.replace("                            ([i], 4) => self.index(*i)?,","                            ([i], 4|6) => self.index(*i)?,")
s=s.replace('                                8 if self.textured => "uv",','                                8 if self.textured => "uv",\n                                9 if self.textured => "uv1",')
s=s.replace("a6:vec2f,a11:vec4f","a6:vec2f,a7:vec2f,a11:vec4f")
s=s.replace("        Ok((code, bindings))","""        if self.fixed&&self.vertex&&self.e.ep.outputs.iter().any(|o|o.field==9){bindings|=1<<25;}
        Ok((code, bindings))""")
p.write_text(s)
p=Path("app/metal-pipeline.mjs")
s=p.read_text().replace('profile===10?api.fixed_bindings()', '(profile===9||profile===10)?api.fixed_bindings()')
s=s.replace('@location(1) @interpolate(linear, center) uv:vec2f','@location(1) @interpolate(linear, center) uv:vec2f,\n  @location(2) @interpolate(linear, center) uv1:vec2f')
s=s.replace('v.color),v.uv,v.position,background,mask)', 'v.color),v.uv,v.uv1,v.position,background,mask)').replace('fixedBytes,readMask,uvMatrix,','fixedBytes,readMask,uvMatrix,dualUV:!!(vert.resources&0x2000000),')
p.write_text(s)
p=Path("app/metal-render.mjs")
p.write_text(p.read_text().replace('if(pipe.uvMatrix)copy(this.vertex,3,432,16);','if(pipe.uvMatrix)copy(this.vertex,3,432,pipe.dualUV?32:16);'))
