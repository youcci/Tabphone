from pathlib import Path
p=Path('app/measure.mjs')
s=p.read_text()
s=s.replace("  page.on('console',msg=>{if(msg.text().startsWith('Input handoff'))console.log(msg.text());});","""  const handoffs=[];
  page.on('console',msg=>{
    if(msg.text().startsWith('Input handoff')){
      console.log(msg.text());
      handoffs.push(Number(msg.text().split(' ')[3]));
    }
  });""")
a=s.index('  await page.mouse.click')
b=s.index('  assert.deepEqual(requests',a)
s=s[:a]+'''  if(process.env.DRAG==='1'){
    // A continuous stroke out and back across the empty strip below the grid.
    const y=b.y+b.height*.72;
    const x=i=>b.x+b.width*(.78-.04*i);
    await page.mouse.move(x(0),y);
    await page.mouse.down();
    for(let i=1;i<=28;i++){
      await page.mouse.move(x(i<=14?i:28-i),y);
      await page.waitForTimeout(17);
    }
    await page.mouse.up();
    await page.waitForTimeout(1800);
    handoffs.sort((a,b)=>a-b);
    const n=handoffs.length;
    assert.ok(n>2,'No motion events received');
    console.log(n,'events, median worker handoff in ms',
      (handoffs[Math.floor((n-1)/2)]+handoffs[Math.floor(n/2)])/2);
  }else{
    await page.mouse.click(b.x+.601*b.width,b.y+.416*b.height,{delay:72});
    await wait('clock');
    await page.waitForTimeout(4000);
    await page.click('[data-key="swipe"]');
    await wait('home');
  }
'''+s[b:]
p.write_text(s)
