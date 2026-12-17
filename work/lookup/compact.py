from pathlib import Path
src=Path('lookup/lookupboth.rs').read_text()
k='        self.tlb_hit(addr, bytes, tlb);\n        let distance'
assert k in src
for name,cond in [('probe64','tlb == area::tlb(1, true) || (tlb == area::tlb(1, false) && bytes < 8)'),('sel64','tlb >= area::tlb(1, false) && bytes != 16'),('probeu','tlb == area::tlb(1, true)')]:
 s=src.replace(k,'''        self.tlb_hit(addr, bytes, tlb);
        if '''+cond+''' { return; }
        let distance''')
 Path('lookup/'+name+'.rs').write_text(s)
