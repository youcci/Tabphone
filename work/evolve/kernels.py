from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text()
kernels=[f'U{2**i}P3F3' for i in range(1,9)]
s=s.replace('const FILTERS: [&str; 16] = [','const FILTERS: [&str; 24] = ['+','.join('"'+x+'"' for x in kernels)+',')
s=s.replace('        let fun = match op {','''        let fun = match op {
            // AIR uses signless integer vectors. Convert through i32 and
            // keep their two's-complement representation for the phase mask.
            A::Convert(d) if self.kernel && c.args.len()==1 && !d.saturate &&
              d.src.elem==Elem::F32 && d.src.lanes==2 && d.dst.lanes==2 &&
              d.dst.elem==Elem::I32 && d.dst_kind==air::intrinsics::NumKind::Signed && d.rounding.is_none()=>{
                return Ok(format!("bitcast<vec2u>(vec2i({}))",self.val(c.args[0])?));
            }''')
s=s.replace('                            BinOp::FAdd => "+",','''                            BinOp::And if self.kernel && matches!(self.ty(inst.ty)?,Type::Int(32))=>"&",
                            BinOp::FAdd => "+",''')
p.write_text(s)
p=Path('app/metal-compute.mjs')
s=p.read_text().replace('entry.length<=8','entry.length<=16')
p.write_text(s)
p=Path('app/check-mps.mjs')
s=p.read_text().replace("'F13']","'F13',"+','.join("'"+k+"'" for k in kernels)+"]").replace('length,32);','length,48);')
s=s.replace('Uint8Array(104)','Uint8Array(112)')
p.write_text(s)
