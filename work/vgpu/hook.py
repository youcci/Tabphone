from pathlib import Path
p=Path('app/metal-commands.mjs')
s="import {uploadLibrary,texture,pipeline} from './metal-pipeline.mjs';\n"+p.read_text()
s=s.replace('constructor(gpu,memory,log)','constructor(gpu,memory,log,compiler)').replace('Object.assign(this,{gpu,memory,log})','Object.assign(this,{gpu,memory,log,compiler})')
s=s.replace("    check(!this.objects.has(id)", """    if(op===530||op===524||op===531)return uploadLibrary(this,op,id,bytes,seq);
    check(!this.objects.has(id)""").replace('    if(op===529)',"""    if(op===525)return pipeline(this,id,bytes,seq);
    if(op===519)return texture(this,id,v);
    if(op===529)""")
p.write_text(s)
p=Path('app/virtual-metal.mjs')
s=p.read_text().replace('constructor(gpu,record,log){','constructor(gpu,record,log,compiler){\n    this.compiler=compiler;').replace('new Client(id,token,this.gpu,link,this.log)','new Client(id,token,this.gpu,link,this.log,this.compiler)').replace('constructor(id,key,gpu,link,log){','constructor(id,key,gpu,link,log,compiler){').replace('new MetalCommands(gpu,this,log)','new MetalCommands(gpu,this,log,compiler)')
p.write_text(s)
p=Path('app/guest-metal.mjs')
s=p.read_text().replace('setupMetalDisk(disks,archive,record,log)','setupMetalDisk(disks,archive,record,wasm,log)').replace('  const controller=new VirtualMetal(gpu,record,log);','  const {instance}=await WebAssembly.instantiate(wasm);\n  const controller=new VirtualMetal(gpu,record,log,instance.exports);')
p.write_text(s)
p=Path('app/worker.mjs');p.write_text(p.read_text().replace('data.archive,data.record,s=>','data.archive,data.record,data.compiler,s=>'))
p=Path('vgpu/run.mjs');p.write_text(p.read_text().replace('wasm,archive,record,files','wasm,archive,record,compiler:bytes("metal-wasm"),files'))
