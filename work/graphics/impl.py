from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs'
p.write_text(p.read_text().replace('|0x247a7e3b8|0x247a7e48c',''))
p=src/'vetro-machine/src/machine/parallel.rs'
p.write_text(p.read_text().replace(' | 0x247a7e3b8 | 0x247a7e48c',''))
p=src/'vetro-machine/src/panel.rs'
s=p.read_text().split('static HIST')[0].replace('fn read(bus:', 'pub(crate) fn read(bus:').replace('bus:&mut impl SysBus,pc:u64','bus:&mut vetro_mmu::MmuBus<impl vetro_jit::SysPhys>,pc:u64')
s=s.replace('if matches!(pc,0x247a7e3b8|0x247a7e48c) {\n        trace(cpu,bus,&regs);','if pc==vetro_jit::sys::VIMAGE_OVER {\n        crate::blend::over(cpu,bus);')
s=s.replace('Access::Read,el:0,aligned:true','Access::Read,el:0,aligned:false')
p.write_text(s)
p=src/'vetro-machine/src/lib.rs'
p.write_text(p.read_text().replace('pub mod panel;', 'pub mod panel;\n#[cfg(target_arch="wasm32")]\npub mod blend;'))
p=src/'vetro-wasm/src/lib.rs'
p.write_text(p.read_text()+'''
#[cfg(target_arch="wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn vetro_blend_counts()->u64 {vetro_machine::blend::counts()}
''')
p=Path('make-source.sh')
p.write_text(p.read_text().replace('crates/vetro-machine/src/panel.rs web','crates/vetro-machine/src/panel.rs crates/vetro-machine/src/blend.rs web'))
p=Path('app/worker.mjs')
s=p.read_text().replace("""      log+='[blends] '+Array.from({length:20},(_,i)=>swaps.vetro_blend_hist(i)).join(',')+'\\n';""","""      const b=swaps.vetro_blend_counts();
      log+='[vImage] '+(b>>32n)+' WebGPU, '+(b&0xffffffffn)+' Wasm SIMD\\n';""")
p.write_text(s)
p=Path('Vetro/web/node/blend.mjs')
s=p.read_text().replace('    const bytes=pixels*4;', '    const start=performance.now();\n    const bytes=pixels*4;').replace('    return 1;', '    return Math.max(1,Math.round((performance.now()-start)*1000));')
p.write_text(s)
