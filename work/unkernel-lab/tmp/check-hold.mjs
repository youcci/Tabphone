import {decodeSchedule} from '../report-schedule.mjs';
import {readFileSync} from 'node:fs';
for(const id of process.argv.slice(2)){
let rows=readFileSync('tmp/next-'+id+'/schedule.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l));
const s=decodeSchedule(rows,16);
console.log(id,s.quality.records,Math.round(s.lastComplete-s.epoch))
for(const [role,tag] of [['home',1],['display',2]]){
const all=rows.flatMap(r=>r.events.filter(e=>(e[1]&15)===tag));
const vals=all.filter(e=>e[0]<23000000000);
console.log(role,all.length,vals.length,'first',Math.round(all[0]?.[0]/1e6),'last',Math.round(all.at(-1)?.[0]/1e6),
vals.slice(-6).map(([ns,t])=>[Math.round(ns/1e6),t>>4&15,t>>8&255].join(':')).join(', '));
}}
