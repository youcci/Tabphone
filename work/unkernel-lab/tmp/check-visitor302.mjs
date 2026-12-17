import {chromium} from 'playwright-core';
import {readFileSync} from 'node:fs';
import {stockScreen} from '../../app/metal-home-check.mjs';
let browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  for(let name of process.argv.slice(2)){
    const encoded=readFileSync(name).toString('base64');
    await page.setContent('<img width="302" height="652" id="screen" src="data:image/png;base64,'+encoded+'">');
    const counts=await page.evaluate(()=>{
      const canvas=new OffscreenCanvas(280,606),ctx=canvas.getContext('2d');
      ctx.drawImage(document.querySelector('img'),0,0,280,606);
      const data=ctx.getImageData(0,0,280,606).data;
      const orange=(r,g,b)=>r>205&&g>90&&g<193&&b<95;
      const white=(r,g,b)=>Math.min(r,g,b)>210;
      const black=(r,g,b)=>Math.max(r,g,b)<15;
      const patch=(x,y,test,width=16)=>{
        let c=0;
        for(let j=y-16;j<y+16;j++)for(let i=x-width;i<x+width;i++){
          let p=4*(j*280+i);if(test(data[p],data[p+1],data[p+2]))c++;
        }
        return c;
      };
      return [patch(54,561,orange),patch(48,90,white),patch(204,146,white),patch(144,442,black),patch(204,146,white,50),patch(204,215,white,50),patch(54,566,orange,22)];
    });
    console.log(name,await stockScreen(page,'clock'),counts.join(' '));
  }
}finally{await browser.close()}
