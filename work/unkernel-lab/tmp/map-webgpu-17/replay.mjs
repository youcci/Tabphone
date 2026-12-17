import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import fs from 'node:fs';
const {outputFiles:[code]}=await build({stdin:{resolveDir:process.cwd(),contents:"export {pipeline} from '../../../app/metal-pipeline.mjs'"},bundle:true,format:'iife',globalName:'MapTest',write:false});
const b=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await b.newPage();
 await page.route('http://localhost/',r=>r.fulfill({contentType:'text/html',body:'<body></body>'}));
 await page.goto('http://localhost/');await page.addScriptTag({content:code.text});
 const read=p=>fs.readFileSync(p).toString('base64');
 const sets=fs.readFileSync(process.argv[2]+'/trace.log','utf8').split('\n').filter(l=>l.startsWith('@VK ')).map(l=>JSON.parse(l.slice(4)));
 const results=await page.evaluate(async([bin,lib,sets])=>{
 const {instance}=await WebAssembly.instantiate(Uint8Array.fromBase64(bin)),bytes=Uint8Array.fromBase64(lib);
 const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice({requiredFeatures:['depth32float-stencil8','depth-clip-control'].filter(f=>adapter.features.has(f))});
 const objects=new Map([[1,{kind:'library',size:bytes.length,next:bytes.length,bytes}]]),notes=[],cmd={compiler:instance.exports,gpu,objects,log:s=>notes.push(s)};
 const out=[];
 for(const [vs,fs,data] of sets){
  if(/^(Clear|Grid|ImageCopy)::/.test(vs))continue;
  const desc=Uint8Array.fromBase64(data),v=new DataView(desc.buffer);
  for(let n of [24,32])v.setBigUint64(n,1n,true);
  objects.delete(2);await MapTest.pipeline(cmd,2,desc,2);
  out.push(vs.split('::')[0]+' '+(objects.has(2)?'ok':notes.at(-1)));
 }
 return out;
 },[read('../../../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'),read('vector.metallib'),sets]);
 console.log([...new Set(results)].join('\n'));
}finally{await b.close()}
