from pathlib import Path
src=Path('capture/trace.mjs').read_text()
s=src.replace('window.guestFrame={format,stride,w,h,command,pixels};','''window.guestFrame={format,stride,w,h,command,pixels};
          const tags=[0,0,0,0,0,0],max=[0,0,0,0,0,0],min=[0,255,255,255,255,255];
          if(data.backdrop){
            const f=new Uint8Array(data.backdrop);
            for(let i=3;i<f.length;i+=4)if(f[i]){
              tags[f[i]]++;
              const avg=Math.round((f[i-1]+f[i-2]+f[i-3])/3);
              max[f[i]]=Math.max(max[f[i]],avg);min[f[i]]=Math.min(min[f[i]],avg);
            }
          }
          queueMicrotask(()=>console.log('DRAWS '+[data.swap||'-',data.surface||'-',document.querySelector('#screen').dataset.glass||'-',document.querySelector('#screen').dataset.backdrop||'-'].join('/')+' '+tags.slice(1).map((n,i)=>n?n+'('+min[i+1]+'-'+max[i+1]+')':'-').join(' ')));''')
s=s.replace("if(mode==='clock')await page.mouse.click(b.x+.61*b.width,b.y+.46*b.height,{delay:70});", """if(mode==='clock'||mode==='settings'){
    await page.mouse.click(b.x+.61*b.width,b.y+(mode==='clock'?.46:.755)*b.height,{delay:70});
    await page.waitForTimeout(mode==='clock'?15600:38000);
    await shot('app');
    await drag(.005,.65,680);
  }else if(mode==='swipe'){
    const yy=b.y+.32*b.height;
    await page.mouse.move(b.x+.95*b.width,yy);
    await page.mouse.down();
    for(let j=1;j<=16;j++){
      await page.mouse.move(b.x+(.95-.926*j/16)*b.width,yy);
      await page.waitForTimeout(1250/16);
    }
    await page.mouse.up();
  }""")
s=s.replace("  await screen.screenshot({path:'capture/'+tag+'-'+name+'.png'});", """  log('display',await page.innerText('#format'),await screen.evaluate(c=>JSON.stringify({...c.dataset})));
  await screen.screenshot({path:'capture/'+tag+'-'+name+'.png'});""")
Path('capture/live.mjs').write_text(s)
