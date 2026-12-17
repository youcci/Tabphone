from pathlib import Path
src=Path('Vetro/crates')
def hook(items):
 p=src/'vetro-jit/src/sys.rs'
 extra=''.join(f'|{name}' for name in items)
 defs=''.join(f'pub const {name}:u64=0x{pc:x};\n' for name,pc in items.items())
 s=Path('render/sys.rs').read_text().replace('pub const PANEL_BEGIN:',defs+'pub const PANEL_BEGIN:')
 s=s.replace('| VIMAGE_OVER | VIMAGE_EXPAND)', '| VIMAGE_OVER | VIMAGE_EXPAND'+extra+')')
 assert s.count(next(iter(items)))==2
 p.write_text(s)
 p=src/'vetro-machine/src/machine/parallel.rs'
 s=Path('render/parallel.rs').read_text().replace('| vetro_jit::sys::VIMAGE_EXPAND','| vetro_jit::sys::VIMAGE_EXPAND'+extra.replace('|','|vetro_jit::sys::'))
 p.write_text(s)
 p=src/'vetro-machine/src/panel.rs'
 s=Path('render/panel.rs').read_text().replace('| vetro_jit::sys::VIMAGE_EXPAND)', '| vetro_jit::sys::VIMAGE_EXPAND'+extra.replace('|','|vetro_jit::sys::')+')')
 p.write_text(s)
