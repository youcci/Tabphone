from pathlib import Path
p=Path('app/glass.mjs')
s="import {glassConstants,makeMetalPipelines} from './metal.mjs';\n"+p.read_text()
s=s.replace('  let light=clamp','  // AIR background\n  let light=clamp')
s=s.replace('  disposeImages(){','''  async installMetal(source){
    const pipelines=await makeMetalPipelines(this.device,glassShader,source);
    if(this.closed)return;
    this.constants=this.device.createBuffer({label:'Glass constants',size:368,
      usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.metal=pipelines;
    this.disposeImages();
  }
  disposeImages(){''').replace('    this.params?.destroy();','    this.params?.destroy();\n    this.constants?.destroy();')
s=s.replace('    this.raw=d.createTexture','    if(this.metal)d.queue.writeBuffer(this.constants,0,glassConstants(w,h));\n    this.raw=d.createTexture')
s=s.replace('this.pipelines[this.raw.format]','(this.metal||this.pipelines)[this.raw.format]').replace('resource:this.material.profiles.createView()}]','resource:this.material.profiles.createView()},\n      ...(this.metal?[{binding:8,resource:{buffer:this.constants}}]:[])]')
s=s.replace('pass.setPipeline(this.pipelines[texture.format])','pass.setPipeline((this.metal||this.pipelines)[texture.format])')
p.write_text(s)
p=Path('app/display.mjs')
s="import {translateGlass} from './metal.mjs';\n"+p.read_text()
s=s.replace('  setGlass(enabled) {','''  async loadMetal(file,bytes) {
    await this.ready;
    if(this.closed||!this.glassEnabled||!this.glass||!this.ctx||this.compiler)return;
    const controller=this.compiler=new AbortController();
    const status=this.canvas.dataset;
    status.metalState='loading';
    try{
      const source=await translateGlass(file,bytes('metal-worker'),bytes('metal-wasm'),controller.signal);
      if(controller.signal.aborted)return;
      await this.glass.installMetal(source);
      if(controller.signal.aborted)return;
      status.metalState='ready';
      if(this.last&&this.texture&&this.glassEnabled)this.upload();
    }catch{
      if(!controller.signal.aborted)status.metalState='fallback';
    }
  }
  setGlass(enabled) {''').replace('          this.canvas.dataset.backdrop=this.glass.capture.count;', '''          this.canvas.dataset.metal=this.glass.metal?this.canvas.dataset.glass:0;
          this.canvas.dataset.backdrop=this.glass.capture.count;''').replace('          delete this.canvas.dataset.glass;','          delete this.canvas.dataset.glass;\n          delete this.canvas.dataset.metal;')
s=s.replace('    this.glass?.close();\n    this.glass=null;','''    this.compiler?.abort();
    delete this.canvas.dataset.metal;
    delete this.canvas.dataset.metalState;
    this.glass?.close();
    this.glass=null;''')
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("  display?.setGlass($('glass').checked);","  display?.setGlass($('glass').checked);\n  if($('glass').checked)display?.loadMetal(sources.get('data.img'),bytes);").replace("    vm.onmessage=receive;","    display?.loadMetal(sources.get('data.img'),bytes);\n    vm.onmessage=receive;")
p.write_text(s)
p=Path('app/index.html')
s=p.read_text().replace('Apple’s original Metal shaders are unavailable.','When the attached disk contains a compatible QuartzCore library, the browser translates its glass background shader locally. Shapes, settings and other effects are still approximations.').replace('<script id="threads"','''<script id="metal-worker" type="text/plain">__METAL_WORKER__</script>
<script id="metal-wasm" type="text/plain">__METAL_WASM__</script>
<script id="threads"''')
p.write_text(s)
p=Path('app/build.mjs')
s=p.read_text().replace('const wasm=',"""const metal=fs.readFileSync('../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm').toString('base64');
const {outputFiles:[translator]}=await build({entryPoints:['metal-worker.mjs'],bundle:true,format:'iife',write:false,minify:true});
const wasm=""").replace("    .replace('__UI__'","    .replace('__METAL_WASM__',metal).replace('__METAL_WORKER__',Buffer.from(translator.contents).toString('base64'))\n    .replace('__UI__'")
p.write_text(s)
p=Path('build.sh')
s=p.read_text().replace('node --test','''(
    cd metal-bridge
    cargo test --locked --lib
    cargo build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
)
node --test''')
p.write_text(s)
p=Path('make-source.sh')
s=p.read_text().replace('cp -R app/.', '''mkdir -p "$dest/metal-bridge/src"
cp metal-bridge/Cargo.{lock,toml} "$dest/metal-bridge/"
cp metal-bridge/src/*.rs "$dest/metal-bridge/src/"
cp -R app/.''')
p.write_text(s)
