import {chromium} from 'playwright-core';
import {visibleGrid} from '../grid-check.mjs';
import {stockScreen} from '../../app/metal-home-check.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await browser.newPage();
 for(const [name,grid] of [['boot',false],['Lock',false],['0.3.1-swipe',false],['0.3.1-Home',true],['diagnostic-settled',true]]){
   const b64=readFileSync('../../outputs/Tabphone-unkernel-'+name+'.png').toString('base64');
   await page.setContent('<img id="screen" src="data:image/png;base64,'+b64+'">')
   const actual=await visibleGrid(page),full=await stockScreen(page,'home');
   console.log(name,actual,full);
   assert.equal(actual,grid);
   assert.equal(full,name==='diagnostic-settled');
 }
}finally{await browser.close()}
