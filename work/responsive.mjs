import {chromium} from 'playwright-core';import path from 'node:path';import fs from 'node:fs';
const b=await chromium.launch({chromiumSandbox:true});
try{
 const p=await b.newPage();
 await p.goto(fs.readFileSync('host-url','utf8').trim());
 await p.setInputFiles('#picker',['Image','data.img','rootfs.img'].map(f=>path.resolve('inputs',f)).concat(path.resolve('four-grid.tps')));
 for(const width of [375,420,820,840,1030,1110,1280,1456]){
   await p.setViewportSize({width,height:820});
   console.log(width,await p.evaluate(()=>[document.documentElement.scrollWidth,document.querySelector('.devices').getBoundingClientRect().height,document.querySelector('#attached').getBoundingClientRect().height]));
   if(width===375||width===1280)await p.screenshot({path:'selector-'+width+'.png',fullPage:true});
 }
}finally{await b.close()}
