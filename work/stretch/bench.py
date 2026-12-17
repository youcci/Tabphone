from pathlib import Path
src=Path('app/measure.mjs').read_text()
boot=Path('milestone/run.mjs').read_text()
boot=boot[boot.index("import http"):boot.index("process.env.DIRECT=")].replace(',cycles="1"','').replace('Interactive.tps','Settled.tps').replace("'perf/'","'stretch/'")
src=src.replace('const [url,folder,saved]=process.argv.slice(2);',boot).replace("  const requests=[];", """  page.on('pageerror',e=>console.log('Page error',e.message));
  page.on('console',m=>{if(/^(?:SURF |MET |JIT |TRACE |error )/.test(m.text()))console.log(m.text())});
  const requests=[];""")
src=src.replace("if(data.type==='metrics')window.guestSample=", """if(data.type==='end')console.log('error '+data.error);
          if(data.type==='motion')console.log('TRACE',Math.round(performance.now()-Math.max(window.swiped||0,window.tapped||0)),data.seconds?.toFixed(3),data.expanding?'open':'close',data.values?.map(v=>v.toFixed(3)).join(' '));
          if(data.type==='metrics')console.log('MET',Math.round(performance.now()-Math.max(window.swiped||0,window.tapped||0)),data.seconds.toFixed(3),data.mips,data.steps,data.read);
          if(data.type==='metrics')window.guestSample=""")
src=src.replace("function record(result,at){", """function record(result,at){
      console.log('SURF',Math.round(at-Math.max(window.swiped||0,window.tapped||0)),result.clock?'clock':result.home?'home':'other',result.stats);
      """).replace('return {clock:dark/n', 'return {stats:[dark,white,red].join(","),clock:dark/n')
Path('stretch/bench.mjs').write_text(src)
