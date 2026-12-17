import {chromium} from 'playwright-core'; import fs from 'node:fs';
for (const opts of [{},{channel:'chrome'},{channel:'chromium'}]){
 const browser=await chromium.launch({headless:true,chromiumSandbox:true,...opts}).catch(e=>{console.log(e.message.slice(0,120))});
 if(!browser)continue;
 const tab=await browser.newPage();
 await tab.goto(fs.readFileSync('perf/endpoint','utf8')+'/v1.html');
 console.log(opts,await tab.evaluate(async()=>{
  const a=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'});
  if(!a)return 'no adapter';
  const d=await a.requestDevice();const {vendor,architecture,description,isFallbackAdapter}=a.info;
  const format=navigator.gpu.getPreferredCanvasFormat();d.destroy();return {vendor,architecture,description,isFallbackAdapter,format};
 })); await browser.close()
}
