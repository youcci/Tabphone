import fs from 'node:fs';
import {Motion} from '../app/motion.mjs';
let m=new Motion(),phase='home',counts={},last=0;
for(const line of fs.readFileSync('milestone/'+process.argv[2]+'.log','utf8').trim().split('\n')){
 if(line.startsWith('Input handoff swipe'))phase='swipe';
 if(!line.startsWith('TRACE '))continue;
 const t=Number(line.split(' ')[1]);
 const rows=JSON.parse(line.slice(line.indexOf('[')));
 if(rows[0][0]===9){
   m.swap({command:'SwapEnd',w:640,h:1384});
   if(phase==='swipe')console.log(t,'swap');continue;
 }
 let e=m.consume(new Float64Array(rows.flat()));
 const a=[...m.layers.values()].filter(l=>l[753]).map(l=>[l.full,...(l[604]?.value.slice(0,2)||[]),l[84]?.value[3],l[753]?.value[0]].map(x=>typeof x==='number'?Math.round(x*100)/100:x).join('/'));
 const g=rows.filter(q=>q[0]===4);
 if(phase==='swipe'&&(e||g.length||a.length&&t-last>160)){
  console.log(t,e?'move':'—',...g.map(q=>'direct '+q.slice(2).map(x=>Math.round(x*100)/100).join('/')),...a);last=t;
 }
}
