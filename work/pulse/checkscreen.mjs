import {chromium} from 'playwright-core';
import {stockScreen} from '../app/metal-home-check.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const b=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await b.newPage();
  const test=async (p,t)=>{
    const data=await page.evaluate(async data=>{
      const img=await createImageBitmap(new Blob([Uint8Array.fromBase64(data)],{type:'image/png'}));
      const c=new OffscreenCanvas(280,606);c.getContext("2d").drawImage(img,163,165,280,606,0,0,280,606);
      return new Uint8Array(await (await c.convertToBlob()).arrayBuffer()).toBase64();
    },fs.readFileSync(p).toString('base64'));
    return stockScreen({locator:()=>({screenshot:()=>Buffer.from(data,'base64')}),evaluate:page.evaluate.bind(page)},t)
  };
  for(const [name,want] of [['profile/settings',true],['wake/settings',false],['wake/back',false],['profile/home',false],['wake/clock',false]]){
    const res=await test('pulse/'+name+'.png','settings');console.log(name,res);assert.equal(res,want);
  }
}finally{await b.close()}
