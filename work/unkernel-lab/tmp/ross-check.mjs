import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import {serve} from '../server.mjs';
const {server,url}=await serve();
let browser;
try{
 browser=await chromium.launch({executablePath:resolve('tmp/ross-chrome'),chromiumSandbox:true,timeout:60000});
 const page=await browser.newPage();
 await page.goto(url);
 const info=await page.evaluate(async()=>{
  const adapter=await navigator.gpu?.requestAdapter();
  return {cpu:await navigator.userAgentData.getHighEntropyValues(['architecture','bitness']),gpu:adapter?.info?.architecture,hardware:adapter&&!adapter.info?.isFallbackAdapter,astc:adapter?.features.has('texture-compression-astc'),jspi:typeof WebAssembly.Suspending,isolated:crossOriginIsolated};
 });
 console.log(JSON.stringify({version:browser.version(),info}));
 const session=await browser.newBrowserCDPSession();
 const pids=(await session.send('SystemInfo.getProcessInfo')).processInfo.map(p=>[p.type,p.id]);
 console.log(pids);
 await page.waitForTimeout(12000);
}finally{await browser?.close();server.close()}
