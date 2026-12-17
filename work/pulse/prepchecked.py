from pathlib import Path
out=Path('pulse/checked')
(out/'run.sh').write_text(Path('turbo/repeat/run.sh').read_text().replace('turbo/repeat','pulse/checked').replace('node app/', 'PROFILE_JIT=1 node pulse/checked/'))
s=Path('app/benchmark-metal.mjs').read_text().replace("from './metal-home-check.mjs'","from '../../app/metal-home-check.mjs'")
s=s.replace("  await page.click('#stop');",'''
  // Check page swipes separately from the launch timings.
  console.log('Main sequence',JSON.stringify(times));
  assert.ok(fs.statSync(output+'/profile.jsonl').size>0);
  for (const stage of ['page2','library','return']){
    await page.waitForTimeout(5000);
    const started=performance.now();
    console.log('EXTRA',stage,((started-start)/1000).toFixed(2));
    if(stage==='return')await page.click('[data-key="64"]');
    else await dragScreen(page,[0.84,0.72],[0.12,0.72]);
    for(let i=0;i<35;i++){
      await page.waitForTimeout(1000);
      const next=await page.innerText('#log'),tail=last.slice(-512);
      const pos=next.startsWith(last)?last.length-tail.length:next.lastIndexOf(tail);
      const fresh=pos<0?next:next.slice(pos+tail.length);
      last=next;
      for(const line of fresh.split('\\n'))if(/\\[GPU\\]|guest breakpoint|guest fault|abort_with|panel link|panic/.test(line))console.log(line.slice(0,240));
      if(await page.isVisible('#start'))throw Error('Guest stopped. '+last.slice(-1100));
      assert.doesNotMatch(fresh,/Rejected Metal buffer|Rejected GPU call|pipeline rejected|Metal link failed/i);
      if(i%4===0)await capture('latest');
      if(i===9||i===19)await capture(stage+'-'+(i+1));
      if(stage==='return'&&await stockScreen(page,'home'))break;
    }
    await capture(stage);
    console.log('CAPTURED',stage,((performance.now()-started)/1000).toFixed(2));
  }
  await page.click('#stop');''')
(out/'benchmark-metal.mjs').write_text(s)
