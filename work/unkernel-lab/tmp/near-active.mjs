import {decodeSchedule,scheduleGroups} from './near-sched.mjs'
import {readFileSync} from 'node:fs'
for(let name of process.argv.slice(2)){
let root='tmp/next-'+name+'/',read=file=>readFileSync(root+file,'utf8').trim();
let s=decodeSchedule(read('schedule.jsonl').split('\n').map(l=>JSON.parse(l)),16);
let g=scheduleGroups(JSON.parse(read('timeline.json')),JSON.parse(read('times.json')));
for(let [k,evs] of Object.entries(g)){
 let list=Array(16).fill(0),last=null,changes=0,n=0,move=0,im=0,dur=0,stay=0,is=0;
 for(let e of evs){
  let [a,b]=e.window;
  for(let row of s.spans.home){
   if(row.kind!=='running'||row.end<a||row.start>b)continue;
   let dt=Math.min(row.end,b)-Math.max(row.start,a);
   if(dt<=0)continue;
   list[row.cpu]+=dt;n++;dur+=dt;
   let m=last!==row.cpu&&last!==null;
   if(m)changes++;
   if(dt===row.end-row.start){
    if(m){move+=dt;im+=row.instructions}
    else{stay+=dt;is+=row.instructions}
   }
   last=row.cpu;
  }
 }
 console.log(name,k,'switches',changes,'of',n,'ms',Math.round(dur),'post-move',Math.round(move),'MIPS',Math.round(im/move/1000),'stay',Math.round(is/stay/1000),'CPUs',list.filter(x=>x>0).length,list.map(x=>Math.round(x*100)/100).join('/'));
}}
