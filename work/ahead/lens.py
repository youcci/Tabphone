from pathlib import Path
src=Path('smooth/lab')
for f in ['Vetro/crates/vetro-machine/src/machine/parallel.rs','Vetro/crates/vetro-jit/src/translate.rs','Vetro/crates/vetro-jit/src/state.rs','app/display.mjs','app/worker.mjs']:
 (src/f).write_bytes(Path(f).read_bytes())
f='Vetro/crates/vetro-jit/src/sys.rs'
s=Path(f).read_text().replace('            | QC_DISTANCE','            | 0x1845b32f4 | 0x1845b3424\n            | QC_DISTANCE')
(src/f).write_text(s)
f='Vetro/crates/vetro-machine/src/blend.rs'
s=Path(f).read_text().replace('    if entry == QC_DISTANCE {','''    if entry == 0x1845b32f4 || entry == 0x1845b3424 {
        let first=entry == 0x1845b32f4;
        let n=cpu.x[if first{3}else{4}];
        if n>16384{return;}
        let mut h=PROFILE.lock().unwrap();
        let mask=(1u64<<48)-1;
        let tag=if first{0}else{10};
        *h.entry((tag<<48)+n).or_default()+=1;
        let [a,b,c,d]=cpu.x[..4].try_into().unwrap();
        for (i,key) in [cpu.x[30],u64::from(a==b)+2*u64::from(a==c)+4*u64::from(a==d), (a|b|if first{0}else{c|d})&3, if first{c}else{0}, (b.wrapping_sub(a))&8191].into_iter().enumerate(){*h.entry(((i as u64+1+tag)<<48)|(key&mask)).or_default()+=n;}
        return;
    }
    if entry == QC_DISTANCE {''')
p=Path('lookup/lens.py').read_text()
exec(p[p.index("p=Path('milestone/sample.py')"):p.index("f='lookup/lens-report.py'")])
