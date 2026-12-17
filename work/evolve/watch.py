from pathlib import Path
src=Path('app/check-guest-metal.mjs').read_text().replace('await page.setInputFiles',"""const output=fs.createWriteStream('evolve/wake.serial',{mode:0o600});
  page.on('console',m=>{const line=m.text();if(line.startsWith('TRACE '))output.write(line.slice(6));});
  await page.evaluate(()=>{
    let prev='';
    const log=document.getElementById('log');
    new MutationObserver(()=>{
      const now=log.textContent;
      let start=0;
      if(prev){
        const tail=prev.slice(-240),pos=now.indexOf(tail);
        if(pos!==-1)start=pos+tail.length;
      }
      console.log('TRACE '+now.slice(start));prev=now;
    }).observe(log,{childList:true,subtree:true,characterData:true});
  });
  await page.setInputFiles""").replace('let size=log.length,connected=false;', 'let size=log.length,connected=false,wake=-99;').replace("console.log((await page.innerText('#status'))", """const status=await page.innerText('#status');
          if(status==='Display asleep'&&i-wake>12){await page.click('[data-key="48"]');wake=i;console.log('WAKE',i);}
          if(status==='Display connected'&&i-wake===5){await page.click('[data-key="swipe"]');console.log('SWIPE',i);}
          console.log(i,status""").replace('            if(!process.env.LONG_BOOT)break;',"""            if(i%10===0||i-wake===3)await page.screenshot({path:'evolve/wake-'+i+'.png'});
            if(!process.env.LONG_BOOT||fs.existsSync('evolve/wake.done'))break;""")
Path('evolve/wake.mjs').write_text(src)
Path('evolve/wake.sh').write_text(Path('evolve/full.sh').read_text().replace('../outputs/','./').replace('app/check-guest-metal','evolve/wake').replace('full.png','wake.png').replace('166','175'))
