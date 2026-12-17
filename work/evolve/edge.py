from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text()
s=s.replace('                (Builtin(_), 0 | 11) | (Buffer(_), 14) => {}','''                (Builtin(_), 0 | 11) => {}
                (Buffer(b),14) if b.location.index==AbiInt::Const(1)&&b.buffer_size==Some(272)=>{}''')
s=s.replace('            Value::Arg(_) if self.fixed => Err("fixed address"),','''            Value::Arg(a) if self.fixed && !self.vertex && a.index()==14 => {
                Ok(Address {base:16,end:288})
            }
            Value::Arg(_) if self.fixed => Err("fixed address"),''')
s=s.replace('                if self.siri {\n                    return Ok(format!("fwidth(', '                if self.siri || self.fixed && !self.vertex {\n                    return Ok(format!("fwidth(')
s=s.replace('''                    I::Gep {
                        src_ty,
                        base,''','''                    I::Gep {src_ty,base:Value::Arg(a),indices,..}
                        if self.fixed && !self.vertex && a.index()==14 && indices.len()==3 => {
                        // Metal::Uniform.image_arg is six float4 values. Preserve
                        // the fragment buffer offset provided by Core Animation.
                        let field=self.index(indices[1])?;
                        let idx=self.index(indices[2])?;
                        let fields=self.layout.field_offsets(*src_ty).ok_or("uniform layout")?;
                        if self.index(indices[0])?!=0 || field!=0 || idx>=6 ||
                            !fields.starts_with(&[0,96]) {return Err("uniform vector");}
                        let base=16+idx*16;
                        self.addresses[id.index()]=Some(Address{base,end:base+16});
                        continue;
                    }
                    I::Gep {
                        src_ty,
                        base,''')
s=s.replace('''                        self.load(inst.ty, *ptr)?
                    }''','''                        if self.fixed && !self.vertex {
                            let a=self.addr(*ptr)?;
                            if a.base>=16 {
                                // The upper bits store the aligned footprint of
                                // fragment buffer 1. Do not copy unused tails.
                                let (_,lanes)=self.shape(inst.ty)?;
                                let bytes=(a.base-16+lanes as usize*4).next_multiple_of(16);
                                if bytes>272 {return Err("fixed uniform range");}
                                bindings=(bindings&255)|((bindings>>8).max(bytes as u32)<<8);
                            }
                        }
                        self.load(inst.ty, *ptr)?
                    }''')
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace('const uvMatrix=vert.textured,', 'const fixedBytes=frag.resources>>>8,uvMatrix=vert.textured,').replace('fixed,uvMatrix,sampled,','fixed,fixedBytes,uvMatrix,sampled,')
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('      if(pipe.lodBias)copy', '      if(pipe.fixedBytes)copy(this.fragment,1,16,pipe.fixedBytes);\n      if(pipe.lodBias)copy')
p.write_text(s)
p=Path('evolve/repro.mjs')
s=Path('vgpu/research/spec.mjs').read_text().replace('vgpu/research/system.log','evolve/opt.log').replace(":'ok'",":api.fixed_bindings()")
p.write_text(s)
