import fs from 'node:fs';
for(const name of process.argv.slice(2)){
 const base='lens/'+name;
 const {w,h,stride=w*4,format}=JSON.parse(fs.readFileSync(base+'.json'));
 const bytes=fs.readFileSync(base+'.bin');
 const col=(x,y)=>(bytes.readUInt32LE(stride*y+4*x)&0xffffff).toString(16).padStart(6,'0');
 const common=new Map;
 for(let y=h*.75|0;y<h;y++)for(let x=0;x<w;x++){
  const c=col(x,y); common.set(c,1+(common.get(c)||0));
 }
 console.log(name,w,h,format,[...common].sort((a,b)=>b[1]-a[1]).slice(0,6));
 const b=h*.73|0;
 const runs=(t,at)=>{let r=[],p,a;for(let i=t?0:b;i<(t?w:h);i++){
   const c=t?col(i,at):col(at,i);if(c!==p){if(i-a>14)r.push(a+'-'+(i-1)+':'+p);a=i;p=c;}
 }return r.join(' ')};
 for(let x of [70,115,270,360,485,500,531,580,585,630,682,812,1010,1080])console.log('x',x,runs(false,x));
 for(let y of [2046,2070,2100,2140,2200,2224,2250,2270,2280,2290,2300,2320,2350,2380,2410,2440,2450,2460,2470,2480])console.log('y',y,runs(true,y));
}
