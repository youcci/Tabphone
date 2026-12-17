    // Consecutive bytes indexing a table of 256 halfwords, with optional
    // integer arithmetic between lookups. Each LDRH overwrites its own
    // zero-extended byte index. Neither base may change inside the run.
    fn indexed_run(&mut self, bb: &Bb, start: usize) -> usize {
        let ops = &bb.insns[start..];
        if ops.len() < 6 || !self.inline_tlb || self.rec.is_some() {
            return 0;
        }
        let Some(sys) = self.sys else { return 0 };
        let pair = |ops: &[Insn]| {
            let [Insn::LdSt {
                size:0, op:MemOp::Load{signed:false,dst64:false},
                addr:AddrMode::Imm{index:Index::Offset,offset},rt,rn,unpriv:false,
            }, Insn::LdSt {
                size:1, op:MemOp::Load{signed:false,dst64:false},
                addr:AddrMode::Reg{rm,extend:3,shift:1},rt:out,rn:table,unpriv:false,
            }, ..] = ops else {return None};
            (rt == rm && rt == out && rt != rn && rt != table && *rt != 31).then_some((*rn,*table,*offset))
        };
        let Some((src,table,0)) = pair(ops) else {return 0};
        if src == 31 || table == 31 {return 0;}
        let (mut n,mut bytes)=(2,1);
        loop {
            let mut j=n;
            while j<n+2 && matches!(ops.get(j),Some(Insn::AddSubReg{setflags:false,rd,..}) if *rd!=src && *rd!=table) {
                j+=1;
            }
            if pair(&ops[j..])!=Some((src,table,bytes)) {break;}
            n=j+2;
            bytes+=1;
        }
        if bytes < 3 {return 0;}
        // Validate both entire ranges before changing any register. A
        // miss, odd table or page split retains every original fault PC.
        let tlb=area::tlb(sys.el,false);
        self.f.block(BLOCK_EMPTY).block(BLOCK_EMPTY);
        for (reg,host,align,size) in [(src,t32(0),1,bytes as u32),(table,t32(1),2,512)] {
            self.get_x(reg);
            self.f.local_set(t64(4));
            self.aligned_hit(t64(4),align,tlb);
            self.in_page(t64(4),align,size);
            self.f.op(op::I32_EQZ).br_if(0);
            self.f.local_get(t32(2)).i64_load(tlb+8).local_get(t64(4)).op(op::I64_ADD).op(op::I32_WRAP_I64).local_set(host);
        }
        // Keep the original order and widths, even on a shared page.
        // Non-flag-setting register adds and subtracts use no temporaries.
        let mut i=0;
        while i<n {
            if let Insn::LdSt{rt,addr:AddrMode::Imm{offset,..},..}=ops[i] {
                self.f.local_get(t32(1)).local_get(t32(0)).i64_load_n(1,offset as u32)
                    .op(op::I32_WRAP_I64).i32_const(1).op(op::I32_SHL).op(op::I32_ADD).i64_load_n(2,0);
                self.set_x(rt);
                i+=2;
            }else{
                self.insn(&ops[i]);
                i+=1;
            }
        }
        self.f.br(1).end();
        self.scalar_run(bb,start,n);
        self.f.end();
        n
    }

