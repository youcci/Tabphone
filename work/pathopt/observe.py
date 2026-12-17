from pathlib import Path
src=Path('orbit/second/probe.py').read_text()
a=src.index("s=Path('orbit/second/candidate.rs')")
b=src.index("s=s.replace('    miss(f);",a)
c=src.index("(src/'translate.rs').write_text(s)",b)
s=src[:a]+src[a:b].replace('orbit/second/candidate.rs','pathopt/places.rs')+'''
s=s.replace("    t.written &= !placed;", """    let moved_writes=(t.written & placed).count_ones();
    t.written &= !placed;""")
s=s.replace("    let mut pro = Func::default();", """    let mut pro = Func::default();
    let live=((load as u32)>>args).count_ones();
    let w=(t.written as u32).count_ones();
    inc(&mut pro,0,live+placed.count_ones());
    inc(&mut pro,1,w+moved_writes);
    inc(&mut pro,2,live);inc(&mut pro,3,w);
    inc(&mut pro,6,1);
    if placed!=0 {inc(&mut pro,7,1);}
    if multi{inc(&mut pro,8,1);}
    if load & flags !=0 {inc(&mut pro,9,1);}
    if t.written & flags !=0 {inc(&mut pro,11,1);}
""")
s=s.replace("                let r = u32::from(reg);", """                let r = u32::from(reg);
                inc(out,4+u32::from(write),1);
""")
s=s.replace("        if self.count && code == NEXT {","        if code == NEXT {").replace("let at = area::EXITS + 8 * why as u32;","let at = area::PROBE + 8 * (21+why as u32);")
'''+src[c:]
Path('pathopt/probe.py').write_text(s)
s=Path('orbit/second/probe.sh').read_text().replace('orbit/second/candidate.rs','pathopt/places.rs').replace('orbit/second/vetro_wasm','pathopt/places/vetro_wasm').replace('orbit/second/','pathopt/').replace('secondsample','placessample')
Path('pathopt/probe.sh').write_text(s)
