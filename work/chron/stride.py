from pathlib import Path
exec(Path('chron/stats.py').read_text().split("a=s.index('    fn aligned_hit")[0])
s=s.replace('    inc(f,29,1);','').replace('        t.bb(bb, multi);','''        if r.sys.is_some_and(|s| s.el==0)&&bb.pc==0x18459b3d0{
            inc(&mut t.f,0,1);
            for (ix,(reg,expected,op)) in [(8,65536,op::I32_EQ),(8,0,op::I32_EQ),(8,65536,op::I32_LT_U),(8,131072,op::I32_LT_U),(1,8,op::I32_GE_U),(1,16,op::I32_GE_U),(1,32,op::I32_GE_U),(1,64,op::I32_GE_U),(1,128,op::I32_GE_U),(1,256,op::I32_GE_U),(1,512,op::I32_GE_U),(1,1,op::I32_EQ)].into_iter().enumerate(){
                t.get_x(reg);
                t.f.op(op::I32_WRAP_I64).i32_const(expected).op(op).if_(BLOCK_EMPTY);
                inc(&mut t.f,1+ix as u32,1);
                t.f.end();
            }
        }
        t.bb(bb, multi);''')
p.write_text(s)
