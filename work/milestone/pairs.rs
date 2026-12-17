    // Linux exception frames and vector context saves use consecutive
    // fixed-offset pairs. A homogeneous sequence wholly inside one page
    // can share the aligned translation. Keep every individual transfer
    // in program order. A miss takes the original paths with individual
    // PCs, fault boundaries and write-watch stops.
    fn pair_run(&mut self, bb: &Bb, start: usize) -> usize {
        let Some(sys)=self.sys else{return 0;};
        let pairs=&bb.insns[start..];
        if !self.inline_tlb || self.rec.is_some() || pairs.len()<3 {return 0;}
        let pair=|insn:&Insn|match *insn {
            Insn::LdStPair{size:3,load,signed:false,index:Index::Offset,offset,rt,rt2,rn}
                if !load || rn==31 || (rn!=rt && rn!=rt2) => Some((8u32,load,rn,offset,rt,rt2)),
            Insn::Simd(SimdInsn::Mem(VecMemInsn::Pair{scale:4,load,index:Index::Offset,offset,rt,rt2,rn})) =>
                Some((16u32,load,rn,offset,rt,rt2)),
            _=>None,
        };
        let Some((width,load,rn,offset,_,_))=pair(&pairs[0]) else{return 0;};
        let mut n=1;
        for insn in &pairs[1..] {
            let Some((w,l,r,o,_,_))=pair(insn) else{break;};
            if (w,l,r)!=(width,load,rn) || o!=offset+(2*width*n as u32) as i64 {break;}
            n+=1;
        }
        if n<3{return 0;}
        self.sp_check(rn);
        self.get_xsp(rn);
        let va=t64(4);
        self.f.i64_const(offset).op(op::I64_ADD).local_set(va);
        let tlb=area::tlb(sys.el,!load);
        self.pair_hit(va,width,2*width*n as u32,tlb);
        self.f.if_(BLOCK_EMPTY);
        let host=t32(2);
        self.f.local_get(host).i64_load(tlb+8).local_get(va).op(op::I64_ADD)
            .op(op::I32_WRAP_I64).local_set(host);
        for (i,insn) in pairs[..n].iter().enumerate(){
            let (_,_,_,_,a,b)=pair(insn).unwrap();
            for (j,r) in [a,b].into_iter().enumerate(){
                let at=(2*i+j) as u32*width;
                if width==16{
                    self.simd=true;
                    // Retain the same 64-bit halves used by ld_q and st_q.
                    for high in [false,true]{
                        let v=Self::v_off(r,high);
                        let addr=at+8*u32::from(high);
                        if load{
                            self.f.local_get(L_STATE).local_get(host).i64_load(addr).i64_store(v);
                        }else{
                            self.f.local_get(host).local_get(L_STATE).i64_load(v).i64_store(addr);
                        }
                    }
                }else if load{
                    self.f.local_get(host).i64_load(at);
                    self.set_x(r);
                }else{
                    self.f.local_get(host);
                    self.get_x(r);
                    self.f.i64_store(at);
                }
            }
        }
        self.f.else_();
        self.inline_tlb=false;
        for (i,insn) in pairs[..n].iter().enumerate() {
            self.index=(start+i) as u64;
            self.pc=bb.pc.wrapping_add(self.index*4);
            self.word=bb.words[start+i];
            self.insn(insn);
        }
        self.inline_tlb=true;
        self.f.end();
        n
    }

