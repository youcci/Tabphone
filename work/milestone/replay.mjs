import {Motion} from '../app/motion.mjs';
import fs from 'node:fs';
const m=new Motion(); let t=0;
for(const line of fs.readFileSync(0,'utf-8').trim().split('\n')){
 const [time,...row]=JSON.parse(line);
 if(!t||time>30000&&t<=30000)m.swap({command:'SwapEnd',w:640,h:1384});
 const v=m.consume(new Float64Array(row));
 if(v)console.log(time,v.cancel?'reject':v.expanding?'launch':'exit',...(v.values||[]).map(x=>x.toFixed(3)));
 t=time;
}
