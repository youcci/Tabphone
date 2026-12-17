from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text()
i=s.index('                    I::Gep {\n                        src_ty,\n                        base: Value::Arg(a),\n                        indices,\n                        ..\n                    } if self.fixed')
j=s.index('                    I::Gep {',i+20)
s=s[:i]+'''                    I::Gep {src_ty,base,indices,..} if self.fixed && !self.vertex=>{
                        self.addresses[id.index()]=Some(self.fixed_gep(*src_ty,*base,indices)?);
                        continue;
                    }
'''+s[j:]
i=s.index('    fn addr(&self,')
s=s[:i]+'''    // Follow constant struct and array indices using the guest AIR layout.
    // image_arg is float4[6] while blend_arg is half4[6]. Both may be
    // addressed by indexing a pointer returned by an earlier GEP.
    fn fixed_gep(&self,mut ty:TypeId,base:Value,indices:&[Value])->Result<Address>{
        let mut a=self.addr(base)?;
        if a.base<16 || indices.is_empty() || indices.len()>8 {return Err("fixed uniform pointer");}
        for (i,&v) in indices.iter().enumerate(){
            let index=self.index(v)?;
            let offset=if i==0{
                self.layout.alloc_size(ty).and_then(|n|n.checked_mul(index as u64)).ok_or("uniform stride")?
            }else{
                match self.ty(ty)?{
                    Type::Struct{fields,..}=>{
                        let off=*self.layout.field_offsets(ty).and_then(|s|s.get(index)).ok_or("uniform field")?;
                        ty=*fields.get(index).ok_or("field type")?;off
                    }
                    Type::Array{elem,len} if (index as u64)<*len=>{
                        ty=*elem;
                        self.layout.alloc_size(ty).and_then(|n|n.checked_mul(index as u64)).ok_or("array stride")?
                    }
                    _=>return Err("fixed uniform index")
                }
            };
            if offset>=(a.end-a.base) as u64 {return Err("uniform offset");}
            a.base+=offset as usize;
        }
        Ok(a)
    }
'''+s[i:]
s=s.replace('''                                let (_, lanes) = self.shape(inst.ty)?;
                                let bytes = (a.base - 16 + lanes as usize * 4).next_multiple_of(16);''','''                                let width=self.layout.store_size(inst.ty).filter(|n|*n<=16).ok_or("uniform width")?;
                                let bytes = (a.base - 16 + width as usize).next_multiple_of(16);''')
p.write_text(s)
