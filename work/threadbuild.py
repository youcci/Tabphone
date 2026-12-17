from pathlib import Path
p=Path('app/build.mjs');s=p.read_text()
s=s.replace('const bundle=await build', """const mt=fs.readFileSync('../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm').toString('base64');
const {outputFiles:[core]}=await build({absWorkingDir:process.cwd(),entryPoints:['../Vetro/web/node/core-worker.mjs'],bundle:true,format:'esm',external:['node:*'],write:false,minify:true});
const bundle=await build""")
s=s.replace(".replace('__WASM__',wasm)", """.replace('__WASM__',wasm).replace('__THREADS__',mt).replace('__CORE__',Buffer.from(core.contents).toString('base64'))""")
p.write_text(s)
p=Path('app/index.html');s=p.read_text().replace('<script id="wasm"', '''<script id="threads" type="text/plain">__THREADS__</script>
<script id="core" type="text/plain">__CORE__</script>
<script id="wasm"''')
s=s.replace('<button class="plain" id="resumeFile">','''<label id="cores-label" hidden>Cores <select id="cores"><option>1</option><option>2</option><option selected>4</option></select></label><button class="plain" id="resumeFile">''')
p.write_text(s)
p=Path('app/ui.js');s=p.read_text().replace("  $('compact').disabled=running||!!checkpoint;","""  $('cores').disabled=running||!!checkpoint;
  $('compact').disabled=running||!!checkpoint;""")
s=s.replace("  $('compact-label').hidden=mode!=='boot';","""  $('compact-label').hidden=mode!=='boot';
  $('cores-label').hidden=mode!=='boot'||!self.crossOriginIsolated;
  $('resumeFile').hidden=mode!=='boot';""")
s=s.replace("    const wasm=bytes('wasm');", """    const cpus=mode==='boot'&&self.crossOriginIsolated?Number($('cores').value):1;
    const multi=mode==='boot'&&self.crossOriginIsolated&&(cpus>1||!!checkpoint);
    const wasm=bytes(multi?'threads':'wasm');
    const core=multi?bytes('core'):null;""")
s=s.replace("mode,resume:mode", "mode,cpus,core,resume:mode")
s=s.replace("  if(d.type==='saved'){","""  if(d.type==='config'){
    $('cores').value=String(d.cpus);$('compact').checked=d.compact;
  } else if(d.type==='saved'){""")
s=s.replace("    $('snapshot').textContent='Save checkpoint'", "    $('snapshot').textContent='Save checkpoint'")
p.write_text(s)
p=Path('app/checkpoint.mjs');s=p.read_text()
idx=s.index('export function restoreVM')
s=s[:idx]+"""export function readConfig(file,read) {
  const first=read(file.slice(0,headSize));
  const {config,version}=JSON.parse(new TextDecoder().decode(first.subarray(0,first.indexOf(0))));
  if(version!=='TAB2'||![1,2,4].includes(config?.cpus)||!Number.isSafeInteger(config?.epoch))throw Error('Invalid checkpoint configuration');
  return config;
}
"""+s[idx:]
p.write_text(s)
p=Path('app/worker.mjs');s=p.read_text().replace('{saveVM,restoreVM}','{saveVM,restoreVM,readConfig}')
s=s.replace('let files, machine,', '''let cpus=1,epoch,coreURL,transitioning=false;
const jitOptions={threshold:64,batch:48};
let files, machine,''')
s=s.replace('machine.setSpeed(56);', '''if(!machine.parallel)machine.setSpeed(cpus===1?56:16);''')
s=s.replace('  if (paused || finished) return;', '  if (paused || finished || transitioning) return;')
s=s.replace("    schedule();\n  } catch(e)", """    if(prepared&&cpus>1&&!machine.parallel){
      transitioning=true;
      startCores().then(()=>{transitioning=false;schedule();}).catch(finish);
    }else schedule();
  } catch(e)""")
s=s.replace('async function boot(data) {',"""async function startCores(){
  if(!paused&&cpus>1&&!machine.parallel){
    await machine.startParallel({jit:jitOptions,workerUrl:coreURL,budget:400000});
    log+='[vm] Running '+cpus+' parallel ARM64 cores.\\n';
  }
}
async function boot(data) {""")
s=s.replace('  files=data.files;',"""  const saved=data.resume?readConfig(data.resume,read):null;
  epoch=saved?.epoch??Math.floor(Date.now()/1000);
  cpus=saved?.cpus??data.cpus;
  if(cpus>1){
    if(!data.core||!self.crossOriginIsolated)throw Error('This multi-core checkpoint requires the Mac launcher.');
    coreURL=URL.createObjectURL(new Blob([data.core],{type:'text/javascript'}));
  }
  files=data.files;""")
s=s.replace("jitBudget:144*1024*1024","jitBudget:(cpus>1?192:144)*1024*1024")
s=s.replace("nowSecs:BigInt(Math.floor(Date.now()/1000))","nowSecs:BigInt(epoch),cpus")
s=s.replace('  machine.setJit(64,48);',"""  send({type:'config',cpus,compact});
  machine.setJit(jitOptions.threshold,jitOptions.batch);
  if(saved)await startCores();""")
s=s.replace("self.onmessage=({data})=>{","""async function exclusive(action){
  transitioning=true;
  try {
    if(machine?.parallel)await machine.stopParallel();
    action();
    if(prepared)await startCores();
    transitioning=false;
    if(!paused)schedule();
  }catch(e){finish(e);}
}
let changes=Promise.resolve();
self.onmessage=({data})=>{""")
s=s.replace("    try{\n      if(!live)", """    changes=changes.then(()=>exclusive(()=>{
    try{
      if(!live)""")
s=s.replace("saveVM(machine,disks,files,{compact,panelReady})","saveVM(machine,disks,files,{compact,panelReady,cpus,epoch})")
s=s.replace("    lastTime=performance.now();lastSteps=Number(machine.steps);\n  }\n  if(data.type==='pause') {\n    paused=data.value;\n    clearTimeout(timer);\n    if (!paused) {lastTime=performance.now();lastSteps=Number(machine.steps);schedule();}", """    lastTime=performance.now();lastSteps=Number(machine.steps);
    }));
  }
  if(data.type==='pause') {
    changes=changes.then(()=>exclusive(()=>{
      paused=data.value;
      if(machine){lastTime=performance.now();lastSteps=Number(machine.steps);}
    }));""")
p.write_text(s)
