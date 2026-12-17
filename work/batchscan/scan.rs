    // Eight 32-bit samples from a horizontal 16.16 fixed-point line.
    // Accept only a complete self-loop. Other scale factors, partial
    // budgets, misses, watched writes and page edges use the normal body.
    fn sample_run(&mut self, bb: &Bb) {
        let Some(sys) = self.sys else { return };
        if bb.insns.len()!=7 || !self.inline_tlb || self.rec.is_some() || self.bb_counts.is_some()
            || self.target(bb.pc)!=bb.pc { return; }
        let Insn::Bitfield { sf:true, op:BfOp::Sbfm, r:14,s:31,rn:x,rd:pixel,.. } = bb.insns[0] else {return};
        let Insn::LogicalImm { sf:true, op:LogicOp::And,imm:0xffff_ffff_ffff_fffc,rn:a,rd:b } = bb.insns[1] else {return};
        let Insn::LdSt { size:2,op:MemOp::Load{signed:false,dst64:false},addr:AddrMode::Reg{rm:c,extend:3,shift:0},rt:d,rn:src,unpriv:false }=bb.insns[2] else {return};
        let Insn::AddSubReg { sf:false,sub:false,setflags:false,shift:Shift::Lsl,amount:0,rm:stride,rn:i,rd:j }=bb.insns[3] else {return};
        let Insn::LdSt {size:2,op:MemOp::Store,addr:AddrMode::Imm{offset:4,index:Index::Post},rt:e,rn:dst,unpriv:false}=bb.insns[4] else {return};
        let Insn::AddSubImm {sf:false,sub:true,setflags:true,imm:1,rn:count,rd:k}=bb.insns[5] else {return};
        if [a,b,c,d,e]!=[pixel;5] || [i,j]!=[x;2] || count!=k ||
          bb.insns[6]!=(Insn::BCond{cond:1,offset:-24}) {return}
        let mut used=1u32<<31;
        for reg in [x,pixel,src,dst,stride,count] {
            if used&(1<<reg)!=0 {return}
            used|=1<<reg;
        }
        // Every taken branch must return to the loop. Leave at least one
        // trip to the scalar body to handle the fallthrough.
        self.f.block(BLOCK_EMPTY);
        self.get_x(count);
        self.f.op(op::I32_WRAP_I64).i32_const(8).op(op::I32_LE_U).br_if(0);
        self.get_x(stride);
        self.f.op(op::I32_WRAP_I64).i32_const(1<<16).op(op::I32_NE).br_if(0);
        self.f.local_get(L_STEPS).i64_const(56).op(op::I64_ADD).local_get(L_LIMIT).op(op::I64_GT_U).br_if(0);
        // SBFX plus the mask gives four times the signed high half of
        // the low word. Do not span the wrap from +32767 to -32768.
        self.get_x(x);
        self.f.op(op::I32_WRAP_I64).local_tee(t32(3)).i32_const(0x7ff8ffff).op(op::I32_GT_S).br_if(0);
        self.get_x(src);
        self.f.local_get(t32(3)).i32_const(16).op(op::I32_SHR_S).i32_const(2).op(op::I32_SHL)
            .op(op::I64_EXTEND_I32_U).op(op::I64_EXTEND32_S).op(op::I64_ADD).local_set(t64(4));
        self.get_x(dst);
        self.f.local_set(t64(5));
        for (addr,host,write) in [(t64(4),t32(0),false),(t64(5),t32(1),true)] {
            let tlb=area::tlb(sys.el,write);
            self.aligned_hit(addr,4,tlb);
            self.in_page(addr,4,32);
            self.f.op(op::I32_EQZ).br_if(0);
            self.f.local_get(t32(2)).i64_load(tlb+8).local_get(addr).op(op::I64_ADD).op(op::I32_WRAP_I64).local_set(host);
        }
        // The two pages may alias. Keep the eight original load/store
        // pairs in order and at their original widths, even on shared RAM.
        for at in (0..32).step_by(4) {
            self.f.local_get(t32(1)).local_get(t32(0)).i32_load(at);
            if at==28 {self.f.local_tee(t32(2));}
            self.f.i32_store(at);
        }
        self.f.local_get(t32(2)).op(op::I64_EXTEND_I32_U);
        self.set_x(pixel);
        self.f.local_get(t32(3)).i32_const(8<<16).op(op::I32_ADD).op(op::I64_EXTEND_I32_U);
        self.set_x(x);
        self.f.local_get(t64(5)).i64_const(32).op(op::I64_ADD);
        self.set_x(dst);
        // Recreate the final SUBS including its operands, for an exit
        // exactly at this budget boundary.
        self.get_x(count);
        self.f.op(op::I32_WRAP_I64).i32_const(7).op(op::I32_SUB).op(op::I64_EXTEND_I32_U).local_set(L_FA);
        self.f.i64_const(1).local_set(L_FB);
        self.flag_op(true,false,count);
        self.jump(bb.pc,56,false);
        self.f.end();
        self.fl=Fl::Unknown;
    }

