import {chromium} from 'playwright-core';
const browser=await chromium.launch({channel:process.env.CHROME?undefined:'chromium',chromiumSandbox:true,executablePath:process.env.CHROME||undefined});
try{
  const p=await browser.newPage({viewport:{width:1376,height:882}});
  const t=await p.evaluate(async()=>{
    const times=[];
    const canvas=document.createElement('canvas');
    document.body.append(canvas);
    const ctx=canvas.getContext('2d');
    for(let i=0;i<81;i++) {
      const t=await new Promise(r=>requestAnimationFrame(r));
      times.push(t);
      ctx.fillStyle=i%2?'#222':'#ccc';
      ctx.fillRect(0,0,320,180);
    }
    const deltas=times.slice(1).map((x,i)=>x-times[i]).sort((a,b)=>a-b);
    return {duration:times.at(-1)-times[0],medianGap:(deltas[39]+deltas[40])/2,hz:80000/(times.at(-1)-times[0])};
  });
  console.log('Chromium canvas without the emulator, 80 animation frame intervals',t);
}finally{await browser.close();}
