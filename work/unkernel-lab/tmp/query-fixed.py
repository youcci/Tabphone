from pathlib import Path
p=Path("adapter.mjs")
s=p.read_text()
a="  if(process.env.LAB_START_WATCH==='1'){"
b=r"""  // Local compiler triage only. Record scalar fixed-function selectors,
  // never library bytes, texture data or argument buffers.
  if(process.env.LAB_FIXED_TRACE==='1'){
    build.onLoad({filter:/\/app\/metal-pipeline\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker='  const n=api.compile_with_constants(profile,constants.length);';
      if(source.split(marker).length!==2)throw Error('Review fixed stage compiler');
      const log=`
  if(profile===10){
    const params=[];
    const d=new DataView(constants.buffer,constants.byteOffset,constants.length);
    for(let i=0;i<constants.length;i+=40){
      const type=d.getUint32(i+4,true);
      if(![29,33,37,41,45,49,53].includes(type))continue;
      const n=type>=45?1:type>=37?2:4;
      params.push([d.getUint32(i,true),type,d['getUint'+(8*n)](i+8,true)]);
    }
    console.log("LABFIXED "+JSON.stringify({result:Math.sign(n),rows:constants.length/40,params}));
  }`;
      return {contents:source.replace(marker,marker+log),loader:'js'};
    });
  }
"""
assert s.count(a)==1
p.write_text(s.replace(a,b+a))
p=Path("check-ui.mjs")
s=p.read_text()
a="  if(profile)page.on('console',m=>{"
b="""  if(process.env.LAB_FIXED_TRACE==='1')page.on('console',m=>{
    if(m.text().startsWith('LABFIXED '))appendFileSync(resolve(captures,'fixed.jsonl'),m.text().slice(9)+'\\n');
  });
"""
assert s.count(a)==1
a2="              await page.locator('#screen').screenshot(shot(sweep?'after-drag-'+index:'after-drag'));"
b2="""              // A failed compositor hides the canvas. Report its actual
              // error before Playwright waits for a screenshot.
              await readLog();
              const fault=await page.getAttribute('#screen','data-gpu-error');
              if(fault)throw Error(fault);
              assert.notEqual(await page.innerText('#status'),'Run failed');
"""
assert s.count(a2)==1
p.write_text(s.replace(a,b+a).replace(a2,b2+a2))
