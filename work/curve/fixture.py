from pathlib import Path
src=Path('curve/sample.py').read_text()
a=src.index('        let mask=')
b=src.index('        return;',a)
src=src[:a]+'''        let k=(base&0x3fffffff)<<10;
        if !m.contains_key(&k){
         m.insert(k,n);
         for (j,b) in bytes.chunks_exact(4).enumerate(){
            m.insert(k+j as u64+1,u32::from_le_bytes(b.try_into().unwrap()) as u64);
         }
         for j in 8..11 {m.insert(k+100+j as u64,cpu.x[j] as u32 as u64);}
        }
'''+src[b:]
src=src.replace('curve/sample.mjs','curve/fixture.mjs')
exec(src)
