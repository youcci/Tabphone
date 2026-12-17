from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs'
s=p.read_text().replace('cfg!(target_arch="wasm32") && sys.el==0', 'cfg!(target_arch="wasm32") && sys.parallel && sys.el==0')
p.write_text(s)
p=src/'vetro-machine/src/blend.rs'
s=p.read_text().replace('    // Successful completion overwrites only the first half of the packed\n    // pair. On timeout or device loss both halves are untouched.','    // The result replaces the first 4*pixels bytes. The buffer remains\n    // unchanged if the GPU times out or the device is lost.')
s=s.replace('static SIMD:AtomicU32','static LOCAL:AtomicU32').replace('SIMD.load','LOCAL.load').replace('SIMD.fetch_add','LOCAL.fetch_add')
s=s.replace('    let mut scratch=[0;4096];','    let mut scratch=[0;4096];')
s=s.replace('    for y in 0..img.height{\n        let mut addr=img.base+y as u64*img.pitch;\n        let mut left=img.width*4;', '''    let packed=img.pitch==img.width as u64*4;
    let (rows,span)=if packed{(1,img.width*img.height*4)}else{(img.height,img.width*4)};
    for y in 0..rows{
        let mut addr=img.base+y as u64*img.pitch;
        let mut left=span;''')
s=s.replace('    if cpu.pc!=entry+4 || !vetro_jit::sys::target(cpu,true,true).fp{return;}', '''    if cpu.pc!=entry+4 || !vetro_jit::sys::target(cpu,true,true).fp{return;}
    // These are normal ABI calls in the little-endian guest. The full
    // emulator handles other contexts or a nonstandard return address.
    if cpu.sys.sctlr_el1 & (1<<24)!=0 || cpu.x[30]==0 || cpu.x[30]&3!=0 || cpu.sp&15!=0 {return;}''')
p.write_text(s)
p=src/'vetro-machine/src/panel.rs'
s=p.read_text().replace('    if cpu.sys.el!=0 || !ENABLED','    if cpu.sys.el!=0 || cpu.sys.sctlr_el1 & (1<<24)!=0 || !ENABLED')
s=s.replace('    let regs=translation_regs(cpu);\n    if matches!(pc,vetro_jit::sys::VIMAGE_OVER|vetro_jit::sys::VIMAGE_EXPAND) {\n        crate::blend::translate(cpu,bus,pc);\n    }else if pc==PANEL_BEGIN {','''    if matches!(pc,vetro_jit::sys::VIMAGE_OVER|vetro_jit::sys::VIMAGE_EXPAND) {
        return crate::blend::translate(cpu,bus,pc);
    }
    let regs=translation_regs(cpu);
    if pc==PANEL_BEGIN {''')
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("  $('screen').hidden=true;", """  const screen=$('screen');
  for(const key of ['backend','w','h','blends','expansions','processedPixels','swap','surface'])delete screen.dataset[key];
  $('screen').hidden=true;""")
s=s.replace("      c.dataset.surface=d.surface;\n    }","""      c.dataset.surface=d.surface;
    }else{
      delete c.dataset.swap;
      delete c.dataset.surface;
    }""")
s=s.replace("      c.dataset.backend=backend;c.dataset.w=w;c.dataset.h=h;", """      c.dataset.backend=backend;c.dataset.w=w;c.dataset.h=h;
      if(backend==='Canvas'){delete c.dataset.swap;delete c.dataset.surface;}""")
p.write_text(s)
p=Path('app/display.mjs')
s=p.read_text().replace('    const {w,h,pixels} = this.last;', '    const {w,h} = this.last;')
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('let blendSlots=[],swaps, direct=false,lastCounts=0n;', 'let blendSlots=[],swaps,direct=false,lastCounts=0n,hadSwap=false;')
s=s.replace('      if(command)onDisplay(command,[command.pixels]);','''      if(command){
        hadSwap=true;
        onDisplay(command,[command.pixels]);
      }''')
s=s.replace('    direct=!!data.enabled;\n    swaps.vetro_swap_enable(+direct);','''    if(direct===!!data.enabled)return;
    direct=!!data.enabled;
    swaps.vetro_swap_enable(+direct);
    if(!direct&&hadSwap&&socket){
      // A panel client caches its last image hash. Reconnect after GPU
      // loss so a return to the original image is never suppressed.
      socket.release();socket=null;connected=false;events.clear();
      hadSwap=false;
    }''')
p.write_text(s)
p=Path('app/check-browser.mjs')
s=p.read_text().replace("        await tab.evaluate(()=>window.testDevice.destroy());", """        if(process.env.DIRECT==='1'){
          await tab.waitForSelector('#screen[data-swap]',{timeout:30000});
          console.log('Direct guest display',await tab.innerText('#format'));
        }
        await tab.evaluate(()=>window.testDevice.destroy());""")
p.write_text(s)
p=Path('app/index.html')
s=p.read_text().replace('WebGPU</b> scales and displays the phone’s frames when hardware acceleration is available. The display switches to Canvas automatically if the GPU is unavailable.', '''WebGPU</b> displays the phone’s frames. With multiple cores on the tested system, <b>SwapEnd</b> indicates a direct IOSurface swap. Selected image operations run on WebGPU or in Wasm. The console shows the counts. Canvas takes over if hardware acceleration is unavailable.''')
p.write_text(s)
p=Path('next/finalcheck.sh')
s=p.read_text().replace('WEBGPU=1 FRAME=1','DIRECT=1 WEBGPU=1 FRAME=1').replace('node app/check-display.mjs', 'serve_local blend\nnode app/check-blend.mjs "$site"\nwait $localpid\nnode app/check-display.mjs').replace('WEBGPU=1 node app/measure','DIRECT=1 WEBGPU=1 node app/measure')
p.write_text(s)
p=Path('next/verify.sh')
s=p.read_text().replace('perf/pairednew-backhome','perf/release-backhome').replace("'Vetro/crates/vetro-jit/src/sys.rs',","'Vetro/crates/vetro-jit/src/sys.rs','Vetro/crates/vetro-machine/src/panel.rs','Vetro/crates/vetro-machine/src/blend.rs','Vetro/web/node/blend.mjs',")
p.write_text(s)
