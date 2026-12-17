from pathlib import Path
src=Path('orbit/probe.py').read_text().replace('orbit/fusion.rs','orbit/second/candidate.rs').replace("(src/'translate.rs').write_text(s)", '''s=s.replace("let distance = area::tlb2(sys.el, !load) - tlb;", "let distance = area::tlb2(sys.el, !load) - tlb;self.f.i32_const(0).local_set(t32(1));").replace("f.local_get(t32(2)).i32_const(distance", "f.i32_const(1).local_set(t32(1));f.local_get(t32(2)).i32_const(distance")
s=s.replace('        inc(&mut self.f,0,1);','        self.f.local_get(t32(1)).if_(BLOCK_EMPTY); inc(&mut self.f,9,1);inc(&mut self.f,28,n as u32);self.f.end(); inc(&mut self.f,0,1);')
(src/'translate.rs').write_text(s)''')
Path('orbit/second/probe.py').write_text(src)
s=Path('orbit/probe.sh').read_text().replace('orbit/thermal','orbit/second').replace('orbit/fusion.rs','orbit/second/candidate.rs').replace('orbit/probe.py','orbit/second/probe.py').replace('orbitsample', 'secondsample').replace('orbit/sample.mjs','orbit/second/sample.mjs').replace('orbit/gen.py','orbit/second/gen.py')
Path('orbit/second/probe.sh').write_text(s)
s=Path('orbit/summary.py').read_text().replace('orbit/sample.log','orbit/second/sample.log').replace('tlb _ chain','tlb hit2way chain').replace('budget - - - total','budget ins2way - - total')
Path('orbit/second/summary.py').write_text(s)
