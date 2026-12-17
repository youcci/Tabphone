from pathlib import Path
import shutil
root=Path('pulse/profile')
shutil.copytree('app',root/'app',dirs_exist_ok=True)
shutil.copytree('Vetro/web/node',root/'Vetro/web/node',dirs_exist_ok=True)
for path in ['Vetro/target','metal-bridge','virtual-metal']:
 p=root/path
 if not p.exists():p.symlink_to(Path(path).resolve())
shutil.copy2('Open Tabphone.command',root)
def replace(path,a,b):
 p=root/path
 s=p.read_text()
 assert a in s,a
 p.write_text(s.replace(a,b,1))
w='app/worker.mjs'
replace(w,'function stats() {',"""let report=0;
globalThis.sums={run:0,turns:0,mail:0,wait:0,cmd:0,draws:0,reads:0,src:0,dst:0,enc:0,copy:0};
function stats() {""")
replace(w,'  const steps=executed();',"""  if(now-report>2000){
    report=now;
    const s=machine.jitStats()||{};
    console.log('SAMPLE '+JSON.stringify({ms:Math.round(now),steps:executed(),serial:metal?.link?.serial,
      disk:disks.bytesRead,...globalThis.sums,...swaps?.jitEngine?.stats,...s}));
  }
  const steps=executed();""")
replace(w,'      const result=machine.run','      const tick=performance.now();\n      const result=machine.run')
replace(w,'      const output=machine.consoleRead();','''      const spent=performance.now()-tick;
      globalThis.sums.run+=spent;globalThis.sums.turns++;if(link?.active)globalThis.sums.mail+=spent;
      const output=machine.consoleRead();''')
replace('app/guest-metal.mjs','      const data=n<=inline?',"""      globalThis.sums.src+=n;
      const data=n<=inline?""")
replace('app/guest-metal.mjs','    const size=code===2?',"""    if(typeof data!=='number')globalThis.sums.dst+=n;
    const size=code===2?""")
replace('app/metal-commands.mjs','    const gpu=this.gpu,ops=operations(bytes);',"""    const t0=performance.now();
    const gpu=this.gpu,ops=operations(bytes);""")
replace('app/metal-commands.mjs','      const spans=[],uploads=[];',"""      const t1=performance.now();globalThis.sums.enc+=t1-t0;
      const spans=[],uploads=[];""")
replace('app/metal-commands.mjs','      const command=encoder.finish();',"""      const t2=performance.now();globalThis.sums.reads+=t2-t1;
      const command=encoder.finish();""")
replace('app/metal-commands.mjs','      const staged=new Map();',"""      const t3=performance.now();globalThis.sums.wait+=t3-t2;
      const staged=new Map();""")
replace('app/metal-commands.mjs','      if(display===this.memory.device?.display)',"""      const t4=performance.now();globalThis.sums.copy+=t4-t3;globalThis.sums.cmd+=t4-t0;globalThis.sums.draws++;
      if(display===this.memory.device?.display)""")
replace('app/benchmark-metal.mjs','  const requests=[],errors=[];',"""  const requests=[],errors=[];
  page.on('console',e=>{if(e.text().startsWith('SAMPLE '))fs.appendFileSync(output+'/profile.jsonl',JSON.stringify({elapsed:performance.now()-start,...JSON.parse(e.text().slice(7))})+'\\n');});""")
replace('app/benchmark-metal.mjs',"if(await page.isVisible('#start'))throw Error","if(await page.isVisible('#start'))console.log(last.slice(-1100));if(await page.isVisible('#start'))throw Error")
(root/'run.sh').write_text(Path('turbo/repeat/run.sh').read_text().replace('turbo/repeat','pulse/profile').replace('node app/', 'node pulse/profile/app/'))
