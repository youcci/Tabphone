p='metal-bridge/src/lib.rs'
s=open(p).read()
def sub(a,b):
 global s
 assert a in s,a
 s=s.replace(a,b,1)
sub('                (Buffer(b), 15) if','''                (Buffer(b), 18) if b.location.index == AbiInt::Const(7) && b.buffer_size == Some(131072) => {}
                (Buffer(b), 30) if b.location.index == AbiInt::Const(4) && p.ty.size == Some(8) => {}
                (Buffer(b), 15) if''')
sub('Type::Int(64) if self.siri','Type::Int(64) if self.siri || self.fixed')
sub('            Value::Arg(_) if self.fixed => Err("fixed address"),','''            Value::Arg(a) if self.fixed && !self.vertex && a.index()==30 => Ok(Address { base:464, end:592 }),
            Value::Arg(_) if self.fixed => Err("fixed address"),''')
sub('            let n = self.index(*limit)?;', '''            // QuartzCore iterates over RGB or RGBA. Validate the stack
            // counter's stores before using the vector width as a hard cap.
            let n = if self.fixed && let Value::Inst(l)=limit &&
             let Some(I::Load{ptr:Value::Inst(p),..})=inst(*l) &&
             matches!(inst(*p),Some(I::Alloca{..})) && from==*f {
                 for (_,s) in b.insts.iter(){
                    if let I::Store{ptr:Value::Inst(q), val,..}=s.kind && q==*p && !matches!(self.index(val)?,3|4){
                        return Err("gamma channel count");
                    }
                 }
                 4
            } else {self.index(*limit)?};''')
sub('        let mut second_sampler', '''        let mut gamma=false;
        let mut color_bytes=0usize;
        let mut gamma_indices=std::collections::BTreeMap::new();
        let mut second_sampler''')
sub('        let loops = if matches!', '        let loops = if self.fixed || matches!')
sub('                M::Fabs =>', '''                M::FSign => "sign",
                M::Fabs =>''')
sub('                    I::Cast {\n                        op: CastOp::Bitcast,','''                    I::Alloca{ty,count,..} if self.fixed && matches!(self.ty(*ty)?,Type::Int(32)) && self.index(*count)?==1 => {
                        code.insert_str(code.find("var pc=").ok_or("stack variable")?, &format!("var tmp{}:u32;\\n",id.index()));
                        continue;
                    }
                    I::Store{ptr:Value::Inst(i),val:x,..} if self.fixed && matches!(b.insts.get(*i).map(|x|&x.kind),Some(I::Alloca{..})) =>
                        format!("tmp{}={}",i.index(),val(x)?),
                    I::Load{ptr:Value::Inst(i),..} if self.fixed && matches!(b.insts.get(*i).map(|x|&x.kind),Some(I::Alloca{..})) =>
                        format!("tmp{}",i.index()),
                    I::Cast{op:CastOp::Bitcast,v} if self.fixed && matches!(self.shape(inst.ty)?,(Type::Int(16),4)) &&
                        matches!(self.shape(self.e.module.value_ty(self.e.func,*v).ok_or("half4 cast")?)?,(Type::Half,4)) => {
                        let x=val(v)?;
                        format!("vec4u(pack2x16float({x}.xy)&65535u,pack2x16float({x}.xy)>>16u,pack2x16float({x}.zw)&65535u,pack2x16float({x}.zw)>>16u)")
                    }
                    // GammaLUTs is two arrays of 32768 half values, indexed
                    // by the high fifteen bits of each half-precision channel.
                    I::Gep{src_ty,base:Value::Arg(a),indices,..} if self.fixed && a.index()==18 => {
                        let [zero,table,index]=&**indices else{return Err("gamma lookup")};
                        let table=self.index(*table)?;
                        if self.index(*zero)?!=0||table>1||self.layout.alloc_size(*src_ty)!=Some(131072) ||
                            self.layout.field_offsets(*src_ty).map(|v|v.as_ref())!=Some(&[0,65536][..]){
                            return Err("gamma table layout");
                        }
                        let x=val(index)?;
                        gamma_indices.insert(id.index(),format!("({}u+({x}&32767u))",table*32768));
                        continue;
                    }
                    I::Load{ptr:Value::Inst(i),..} if gamma_indices.contains_key(&i.index()) && matches!(self.ty(inst.ty)?,Type::Half) => {
                        let x=&gamma_indices[&i.index()];
                        gamma=true;
                        format!("unpack2x16float(gammaTables[{x}>>1u])[{x}&1u]")
                    }
                    I::Cast {
                        op: CastOp::Bitcast,''')
sub('} if self.profile >= 118 => {\n                        let op', '} if self.profile >= 118 || self.fixed => {\n                        let op')
sub('                            if a.base >= 16 {','''                            if a.base>=464 {
                                let width=self.layout.store_size(inst.ty).filter(|n|*n<=16).ok_or("color uniform width")?;
                                color_bytes=color_bytes.max((a.base-464+width as usize).next_multiple_of(8));
                            } else if a.base >= 16 {''')
sub('BinOp::Add if matches!(self.profile, 112 | 117)', 'BinOp::Add if self.fixed || matches!(self.profile, 112 | 117)')
sub('BinOp::LShr if self.siri','BinOp::LShr if self.siri || self.fixed')
sub('} if self.siri\n                        && matches!(\n                            self.ty(self.e.module.value_ty(self.e.func, *v).ok_or("cast")?)?', '} if (self.siri || self.fixed)\n                        && matches!(\n                            self.ty(self.e.module.value_ty(self.e.func, *v).ok_or("cast")?)?')
sub('                    I::ExtractElement { vec, idx } => {','''                    I::ExtractElement {vec,idx:Value::Inst(i)} if self.fixed => format!("{}[v{}]",val(vec)?,i.index()),
                    I::InsertElement {vec,elt,idx:Value::Inst(i)} if self.fixed => {
                        writeln!(code,"{dst}={}; {dst}[v{}]={};",val(vec)?,i.index(),val(elt)?).unwrap();
                        continue;
                    }
                    I::ExtractElement { vec, idx } => {''')
sub('        Ok((code, bindings))','''        bindings |= (u32::from(gamma)<<29) | (((color_bytes/8) as u32)<<17);
        Ok((code, bindings))''')
open(p,'w').write(s)
