import {chromium} from 'playwright-core';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {materialPrelude} from '../app/metal-material.mjs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
const lib={bytes:b,size:b.length,kind:"library",next:b.length};
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await browser.newPage();await page.goto(pathToFileURL('Tabphone.html').href);
 for(const p of [114,115,116,117]){
 const code=materialPrelude(p===114,p)+compile(a,lib,p===114?11:p===117?96:80).code+compile(a,lib,p).code;
 console.log(p,await page.evaluate(async code=>{
 const device=await (await navigator.gpu.requestAdapter()).requestDevice();
 const {messages}=await device.createShaderModule({code}).getCompilationInfo();
 device.destroy();return messages.slice(0,4).map(m=>[m.message,code.split('\n')[m.lineNum-1]]);
 },code));
 }
}finally{await browser.close();}
