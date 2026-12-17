    // Four trips through a repeated 64-byte vector fill. Keep the two
    // halves of Q in locals. A memory.fill or wider store could change
    // the accesses seen by other cores.
    fn fill_run(&mut self, bb: &Bb) {
        let Some(sys) = self.sys else { return };
        if !self.inline_tlb || self.rec.is_some() || self.bb_counts.is_some() || self.target(bb.pc) != bb.pc {
            return;
        }
        let [Insn::Simd(SimdInsn::Mem(VecMemInsn::Pair { scale:4, load:false, index:Index::Offset, offset:0,
              rn:dst,rt:v,rt2:v2 })),
             Insn::Simd(SimdInsn::Mem(VecMemInsn::Pair { scale:4, load:false, index:Index::Offset, offset:32,
              rn:base,rt:v3,rt2:v4 })),
             Insn::AddSubImm { sf:true,sub:false,setflags:false,imm:64,rn:a,rd:b },
             Insn::AddSubImm { sf:true,sub:true,setflags:true,imm:64,rn:count,rd:c },
             Insn::BCond { cond:8,offset:-16 }] = bb.insns.as_slice() else { return };
        if *dst == 31 || *count == 31 || dst == count || count != c ||
            [base,a,b] != [dst;3] || [v2,v3,v4] != [v;3] {
            return;
        }
        // Every B.HI must be taken, including the last one. Check the
        // whole span before the first write. The ordinary body handles
        // partial budgets, cross-page pairs, watchpoints and faults.
        let tlb = area::tlb(sys.el, true);
        let va = t64(4);
        self.f.block(BLOCK_EMPTY);
        self.get_x(*count);
        self.f.i64_const(256).op(op::I64_LE_U).br_if(0);
        self.f.local_get(L_STEPS).i64_const(20).op(op::I64_ADD).local_get(L_LIMIT).op(op::I64_GT_U).br_if(0);
        self.get_x(*dst);
        self.f.local_set(va);
        self.aligned_hit(va,16,tlb);
        self.in_page(va,16,256);
        self.f.op(op::I32_EQZ).br_if(0);
        let host = t32(2);
        self.f.local_get(host).i64_load(tlb+8).local_get(va).op(op::I64_ADD).op(op::I32_WRAP_I64).local_set(host);
        self.get_v(*v,false);
        self.f.local_set(t64(0));
        self.get_v(*v,true);
        self.f.local_set(t64(1));
        for at in (0..256).step_by(16) {
            self.f.local_get(host).local_get(t64(0)).i64_store(at);
            self.f.local_get(host).local_get(t64(1)).i64_store(at+8);
        }
        self.f.local_get(va).i64_const(256).op(op::I64_ADD);
        self.set_x(*dst);
        // Keep the operands of the fourth SUBS for a precise budget exit.
        self.get_x(*count);
        self.f.i64_const(192).op(op::I64_SUB).local_set(L_FA);
        self.f.i64_const(64).local_set(L_FB);
        self.flag_op(true,true,*count);
        self.jump(bb.pc,20,false);
        self.f.end();
        self.fl = Fl::Unknown;
    }

