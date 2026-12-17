import {readFileSync} from 'node:fs';
for (const n of process.argv.slice(2)){const t=JSON.parse(readFileSync('tmp/next-'+n+'/schedule.jsonl','utf8').split('\n')[0]).epoch;
const rows=readFileSync('tmp/next-'+n+'/activity.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l));
console.log(n,rows.length);
for(const key of ['runningboardd','SpringBoard','backboardd','metal-link']){
 let ms=Array(14).fill(0),last=0,first;
 for(let r of rows){
   const f=r.counts[key];if(!f)continue;
   const at=r.at-t;
   first??=at; last=at;
   if(at>=7000&&at<21000)ms[Math.floor(at/1000)-7]+=Object.values(f).reduce((a,b)=>a+b,0);
 }
 console.log(key,Math.round(first),Math.round(last),ms.join(' '));
}}
