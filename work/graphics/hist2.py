from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs'
s=p.read_text()
p.write_text(s.replace('|VIMAGE_OVER))','|VIMAGE_OVER|0x247a7e3b8|0x247a7e48c))'))
p=src/'vetro-machine/src/machine/parallel.rs'
p.write_text(p.read_text().replace('::VIMAGE_OVER)','::VIMAGE_OVER | 0x247a7e3b8 | 0x247a7e48c)'))
p=src/'vetro-machine/src/panel.rs'
s=p.read_text().replace('if pc==vetro_jit::sys::VIMAGE_OVER {\n        trace(cpu,bus,&regs);','if matches!(pc,0x247a7e3b8|0x247a7e48c) {\n        trace(cpu,bus,&regs);')
s=s[:s.index('    let mut code=[0;0x25c];')]+s[s.index('    let mut meta=[0u8;32];'):]
p.write_text(s.replace('regs,cpu.x[2]','regs,cpu.x[1]'))
