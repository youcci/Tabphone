from pathlib import Path
def edit(file,changes):
 s=(Path('pulse/orig')/file).read_text()
 for a,b in changes:
  assert s.count(a)==1,(a,s.count(a))
  s=s.replace(a,b)
 (Path('app')/file).write_text(s)
edit('ui.js',[("vm.postMessage({type:'start',...metal,mode,", """vm.postMessage({type:'start',...metal,mode,profile:location.hash==='#jit-profile',
      """)])
edit('worker.mjs',[
('function stats() {', '''// Opt-in local diagnostics. One machine owns this dedicated worker.
// JIT counters describe the coordinator core. Steps cover all cores.
// Command-buffer intervals can overlap machine.run() and are not GPU timestamps.
let profile,lastReport=0;
function stats() {'''),
('  const steps=executed();', '''  const steps=executed();
  if(profile&&now-lastReport>=2000){
    lastReport=now;
    console.debug('[Tabphone profile] '+JSON.stringify({
      ms:Math.round(now),steps,serial:metal?.link?.serial,disk:disks.bytesRead,
      ...profile,...swaps?.jitEngine?.stats,...machine.jitStats()
    }));
  }'''),
('      const result=machine.run', '''      const start=profile?performance.now():0;
      const result=machine.run'''),
('      const output=machine.consoleRead();','''      if(profile)profile.run+=performance.now()-start;
      const output=machine.consoleRead();'''),
('  pendingInput=data.pendingInput;', '''  if(data.profile)profile={run:0,cmd:0,draws:0,enc:0,reads:0,wait:0,copy:0};
  pendingInput=data.pendingInput;'''),
('    metal.gpu.lost.then(','''    if(profile)metal.profile=profile;
    metal.gpu.lost.then(''')])
edit('metal-commands.mjs',[
('    const gpu=this.gpu,ops=operations(bytes);','''    const profile=this.memory.device?.profile;
    const start=profile?performance.now():0;
    const gpu=this.gpu,ops=operations(bytes);'''),
('      const spans=[],uploads=[];', '''      const encoded=profile?performance.now():0;
      const spans=[],uploads=[];'''),
('      const command=encoder.finish();','''      const prepared=profile?performance.now():0;
      const command=encoder.finish();'''),
('      const staged=new Map();','''      const mapped=profile?performance.now():0;
      const staged=new Map();'''),
('      if(display===this.memory.device?.display)', '''      if(profile){
        // Count only completed submissions. The wait includes validation,
        // queueing and mapping. Reads include upload and readback setup.
        const end=performance.now();
        profile.draws++;
        profile.cmd+=end-start;
        profile.enc+=encoded-start;
        profile.reads+=prepared-encoded;
        profile.wait+=mapped-prepared;
        profile.copy+=end-mapped;
      }
      if(display===this.memory.device?.display)''')])
edit('metal-tests.mjs',[
('  const cmd=new MetalCommands(gpu,{read(at,n){reads.push([at,n]);return Uint8Array.of(42);},','''  const profile={draws:0,cmd:0,enc:0,reads:0,wait:0,copy:0};
  const cmd=new MetalCommands(gpu,{device:{profile},read(at,n){reads.push([at,n]);return Uint8Array.of(42);},'''),
('    await assert.rejects(cmd.execute(stream(2)),/region/);','''    await assert.rejects(cmd.execute(stream(2)),/region/);
    assert.equal(profile.draws,1);
    assert.ok(Math.abs(profile.cmd-profile.enc-profile.reads-profile.wait-profile.copy)<1e-6);''')])
edit('benchmark-metal.mjs',[
('  await page.goto(url);', '''  // PROFILE_JIT=1 samples local counters from the release build. URL
  // fragments stay in the browser and do not change the launch request.
  const profile=process.env.PROFILE_JIT==='1';
  if(profile){
    assert.ok(output,'Provide a directory for profile.jsonl');
    const file=path.join(output,'profile.jsonl'),prefix='[Tabphone profile] ';
    fs.writeFileSync(file,'');
    page.on('console',message=>{
      const text=message.text();
      if(text.startsWith(prefix)){
        const sample=JSON.parse(text.slice(prefix.length));
        fs.appendFileSync(file,JSON.stringify({elapsed:performance.now()-start,...sample})+'\\n');
      }
    });
  }
  await page.goto(profile?url+'#jit-profile':url);''')])
