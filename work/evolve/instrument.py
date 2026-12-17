from pathlib import Path
src=Path('app')
target=Path('evolve')
s=(src/'build.mjs').read_text()
s=s.replace("process.chdir(fileURLToPath(new URL('.',import.meta.url)));","process.chdir(fileURLToPath(new URL('../app',import.meta.url)));")
s=s.replace("entryPoints:['worker.mjs'],","""entryPoints:['worker.mjs'],plugins:[{
  name:'measure',
  setup(b){
    b.onLoad({filter:/metal-commands\\.mjs$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('const signals=new Map()', "this.log('ops '+this.memory.id+' '+ops.map(o=>o[0]).join(',').slice(0,480));const signals=new Map()").replace("const v=view(bytes),op=u32(v,0),id=u64(v,16);", "const v=view(bytes),op=u32(v,0),id=u64(v,16);if([514,519,520,521,523].includes(op))this.log('resource '+this.memory.id+' '+op+' '+Array.from({length:Math.min(32,bytes.length/4-4)},(_,i)=>u32(v,16+i*4)).join(','));").replace('for(const [op,v] of ops){',"for(const [op,v] of ops){if(op===1)this.log('pass '+Array.from({length:Math.min(85,v.byteLength/4)},(_,i)=>u32(v,4*i)).join(','));")}));
    b.onLoad({filter:/metal-pipeline\\.mjs$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('const fixed=vs===', "cmd.log('pipeline '+cmd.memory.id+' '+label+' descriptor '+[68,76,84,92,96,100,104,108,112,128].map(p=>u32(v,p)).join(','));const fixed=vs===")}));
    b.onLoad({filter:/worker\\.mjs$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace("throw Error('The system compositor needs an unsupported Metal pipeline. Turn off Experimental Metal to boot.');","void 0;")}));
  }
}],""")
s=s.replace("entryPoints:['ui.js'],","""entryPoints:['ui.js'],plugins:[{name:'capture',setup(b){b.onLoad({filter:/ui\\.js$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('function append(str) {', "function append(str) { console.log('TRACE '+str);")}))}}],""")
(target/'instrument.mjs').write_text(s)
s=(src/'check-guest-metal.mjs').read_text()
s=s.replace("  await page.goto(url);", """  const output=fs.createWriteStream(process.env.OUT+'.serial',{mode:0o600});
  page.on('console',m=>{const line=m.text();if(line.startsWith('TRACE '))output.write(line.slice(6));});
  await page.goto(url);""")
a=s.index("          const next=")
b=s.index("        }\n        assert.ok(connected",a)
s=s[:a]+"""          console.log(i,await page.innerText('#status'),await page.innerText('#speed'));
          if(await page.isVisible('#start'))throw Error('System halted during observation');
          if(await page.isVisible('#screen')){
            connected=true;
            await page.screenshot({path:process.env.OUT+'.png'});
          }
"""+s[b:]
(target/'observe.mjs').write_text(s)
s=Path('vgpu/run15.sh').read_text().replace('../outputs/','./evolve/').replace('OBSERVE=37','OBSERVE=${2:-108}').replace('CAPTURE=vgpu/coldframe15.png node app/check-guest-metal.mjs','OUT="evolve/$1" node evolve/observe.mjs')
(target/'run.sh').write_text(s)
