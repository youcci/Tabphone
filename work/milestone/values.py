from pathlib import Path
src=Path('milestone/instrument.py').read_text()
a=src.index('s=(backup/')
src=src[:a]+'''entries={'0x184448f80':'0xce6a69cd11874f48','0x18447abe0':'0x74a9e829ca5ae909'}
'''+src[a:]
a=src.index('    let v=&cpu.v;')
b=src.index("(src/'vetro-machine/src/panel.rs').write_text(s)",a)
src=src[:a]+'''    if let Some(data)=render_values(cpu,bus,pc){
        let mut q=OBSERVED.lock().unwrap();
        if q.0.len()<93*2048{q.0.extend_from_slice(&data);}
    }
}
\'\'\'
s+=Path('milestone/render-values.rs').read_text()
'''+src[b:]
src=src.replace('i+=28','i+=93').replace('i+28','i+93')
exec(src)
