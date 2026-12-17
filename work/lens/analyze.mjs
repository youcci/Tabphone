import fs from 'node:fs';
import {MaterialScanner} from '../app/materials.mjs';
export const names=['phone-home','phone-second','phone-clock','ctrl-center','ctrl-settled'];
export function frame(name){
 const base='lens/'+name;
 const metadata=JSON.parse(fs.readFileSync(base+'.json'));
 const bytes=fs.readFileSync(base+'.bin');
 return {...metadata,pixels:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
}
if(process.argv[1]?.endsWith('analyze.mjs')){
 const scanner=new MaterialScanner();
 for(const name of names){
  const f=frame(name);
  console.log(name,scanner.scan(f).map(v=>[v.x,v.y,v.w,v.h,v.exponent.toFixed(2),v.color.toString(16)]));
 }
}
