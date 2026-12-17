import fs from 'node:fs';
const dirs=fs.readdirSync('tmp').filter(n=>/^next-[a-z]+$/.test(n));
const groups={};const examples=[];
for(const dir of dirs){
const root='tmp/'+dir+'/';
if(!fs.existsSync(root+'telemetry.jsonl')||!fs.existsSync(root+'../'+dir+'.log'))continue;
const raw=fs.readFileSync(root+'telemetry.jsonl','utf8').trim();if(!raw)continue;
const rows=raw.split('\n').map(l=>JSON.parse(l)),log=fs.readFileSync(root+'../'+dir+'.log','utf8');
if(!rows[0]?.relay?.serial||!rows[0].jit||rows.at(-1).ms<30000||rows.some((r,i)=>i&&r.ms<rows[i-1].ms))continue;
const first=rows.find(r=>r.frames>0);
const firstWindow=rows.filter(r=>r.ms>=15500&&r.ms<30100);
if(firstWindow.length<5)continue;
const quiet=firstWindow.every(r=>!r.frames&&!r.relay.clients&&!r.relay.active&&r.relay.serial===firstWindow[0].relay.serial)&&
firstWindow.at(-1).jit.attempts-firstWindow[0].jit.attempts<=96;
const key=first?'presented':log.includes('Timed out waiting for the guest display service')?'timeout':'other';
let g=groups[key]??={records:0,quiet:0,maxFirst:0};
g.records++;if(first)g.maxFirst=Math.max(g.maxFirst,first.ms);if(quiet)g.quiet++;
if(key!=='presented'||quiet)examples.push([dir.slice(5),key,!!quiet,firstWindow[0].relay.serial,firstWindow.at(-1).jit.attempts-firstWindow[0].jit.attempts]);
}
console.log(groups,examples.slice(-16));
