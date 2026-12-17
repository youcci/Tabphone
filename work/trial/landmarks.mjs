import {chromium} from 'playwright-core';
import {stockHome,stockScreen} from '../app/metal-home-check.mjs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{const p=await browser.newPage({viewport:{width:1380,height:910}});
for(const file of process.argv.slice(2)){
  await p.goto(pathToFileURL(path.resolve(file)).href);
  await p.evaluate(()=>{const img=document.querySelector('img');img.id='screen';img.style='position:absolute;left:0;top:0;width:280px;height:606px;object-fit:none;object-position:-164px -164px;';});
  console.log(file,await stockHome(p),await stockScreen(p,"settings"),await stockScreen(p,"panel"));
}
}finally{await browser.close();}
