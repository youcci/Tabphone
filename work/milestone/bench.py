from pathlib import Path
src=Path('app/measure.mjs').read_text()
src=src.replace("const [url,folder,saved]=process.argv.slice(2);",'''import http from 'node:http';
const [name,cycles="1"]=process.argv.slice(2);
const folder='inputs',saved='checkpoints/Interactive.tps';
assert.match(name,/^[a-z0-9-]+$/);
const html=fs.readFileSync('perf/'+name+'.html');
const server=http.createServer((req,res)=>{
 if(req.url!=='/'){res.writeHead(404);res.end();return}
 res.writeHead(200,{'Content-Type':'text/html','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'});
 res.end(html);server.close();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
server.unref();
const url='http://127.0.0.1:'+server.address().port+'/';
process.env.DIRECT=process.env.WEBGPU='1';''').replace("  const requests=[];", """  const requests=[];
  page.on('pageerror',e=>console.log('Page error',e.message));
  page.on('console',m=>{if(/^(?:SURF |MET |JIT |TRACE |error )/.test(m.text()))console.log(m.text())});""")
src=src.replace("if(data.command==='SwapEnd')stamps", """if(data.type==='metrics'){window.timing=data; if(!window.lastMetric||performance.now()-window.lastMetric>3000){
            console.log('MET',Math.round(performance.now()),data.seconds.toFixed(3),data.mips,data.steps,data.read);window.lastMetric=performance.now()}}
          if(data.command==='SwapEnd')stamps""")
src=src.replace('window.framesSeen.push({at,...result});',"""window.framesSeen.push({at,...result});console.log('SURF',Math.round(at),window.timing?.seconds?.toFixed(3),Math.round(at-Math.max(window.tapped||0,window.swiped||0)),result.clock?'clock':result.home?'home':'other');""")
src=src.replace('    await page.mouse.click','''    for(let i=0;i<Number(cycles);i++){
    console.log("Launch",i+1,await page.evaluate(()=>[performance.now(),window.timing.seconds]));
    await page.mouse.click''',1).replace("    await wait('clock');", """    await wait('clock');
    if(process.env.VIS)await page.screenshot({path:'milestone/'+name+'-clock.png'});""").replace("    await wait('home');", """    await wait('home');
    if(process.env.VIS)await page.screenshot({path:'milestone/'+name+'-home.png'});
    if(i+1<Number(cycles))await page.waitForTimeout(3000);
    }""")
Path('milestone/run.mjs').write_text(src)
