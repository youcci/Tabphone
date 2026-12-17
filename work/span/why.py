from pathlib import Path
src=Path('span/probe.py').read_text()
a=src.index("s=s.replace('                done += r.steps;'")
b=src.index("s=s.replace('        board.cores.parallel_steps",a)
src=src[:a]+src[b:]
src=src.replace('for (i,&v) in self.track.iter()', 'let Some(jit)=self.jit.as_ref() else{return};\n   for (i,&v) in jit.stats().targets.iter()')
exec('\n'.join(l for l in src.splitlines() if not l.startswith('assert s.count')))
d=Path('smooth/lab/Vetro/crates/vetro-jit/src')
p=d/'sys.rs'
s=p.read_text().replace('pub struct SysJitStats {', 'pub struct SysJitStats {\n    pub targets:[u64;32],')
s=s.replace('                self.cache.missed = Some((pc, ctx, look));','''                if matches!(look,Look::Cold) && self.el==0 {
                    let why=state::read_u32(mem,at,area::EXITS) as usize;
                    let group=if self.regs.ttbr0&0x0000_ffff_ffff_f000==0x55435000 {0} else {15};
                    self.cache.stats.targets[group+why]+=1;
                    let entry=&self.cache.front[front_index((pc,self.fl))];
                    let seen=if entry.key()==(pc,self.fl){entry.seen}else{0};
                    let bin=match seen{0=>0,1=>1,2..=3=>2,4..=7=>3,8..=15=>4,16..=31=>5,32..=63=>6,_=>7};
                    self.cache.stats.targets[group+7+bin]+=1;
                }
                self.cache.missed = Some((pc, ctx, look));''')
p.write_text(s)
p=d/'translate.rs'
s=p.read_text().replace('if self.count && code == NEXT {','if code == NEXT {')
a=s.index('            let at = area::EXITS + 8 * why')
b=s.index('        self.why = None;',a)
s=s[:a]+'''            self.f.local_get(L_STATE).i32_const(why as i32).i32_store(area::EXITS);
        }
'''+s[b:]
p.write_text(s)
