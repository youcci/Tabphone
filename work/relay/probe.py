from pathlib import Path
src=Path('pathopt/trimprobe.py').read_text().replace('orbit/state','relay/base/state').replace('orbit/sys','relay/base/sys').replace('orbit/parallel','relay/base/parallel').replace('pathopt/trim.rs','relay/base/translate.rs').replace('PROBE+256','PROBE+512').replace('u64;32','u64;64').replace('[0;32]','[0;64]').replace('AtomicU64;128','AtomicU64;256').replace('new(0)};128','new(0)};256').replace('self.idx*32+i','self.idx*64+i').replace('self.idx*32+31','self.idx*64+33')
a=src.index('    inc(f,10,1);')
b=src.index("(src/'translate.rs').write_text(s)",a)
src=src[:a]+"""    inc(f,0,1);''')
s=s.replace('                let r = u32::from(reg);','''                let r = u32::from(reg);
                inc(out,r+32*u32::from(write),1);
''')
s=s.replace('    let mut pro = Func::default();','''    let mut pro = Func::default();
    inc(&mut pro,1,1);
    for reg in args..=B_SP {
      if load & (1<<reg)!=0 {inc(&mut pro,reg,1);}
      if t.written & (1<<reg)!=0 {inc(&mut pro,32+reg,1);}
    }''')
s=s.replace('        if self.count && code == NEXT {','        if self.why==Some(Exit::Ret) && code==NEXT {').replace('let at = area::EXITS + 8 * why as u32;', 'let at = area::PROBE + 8 * 32;')
"""+src[b:]
exec(src)
