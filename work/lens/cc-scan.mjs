import fs from 'node:fs';
for(const name of process.argv.slice(2)){
 const base='lens/'+name;
 const {w,h,stride=w*4,format}=JSON.parse(fs.readFileSync(base+'.json'));
 const bytes=fs.readFileSync(base+'.bin');
 const col=(x,y)=>(bytes.readUInt32LE(stride*y+4*x)&0xffffff).toString(16).padStart(6,'0');
 const common=new Map;
 for(let y=0;y<h;y+=2)for(let x=0;x<w;x+=2){
  const c=col(x,y); common.set(c,1+(common.get(c)||0));
 }
 console.log(name,w,h,format,[...common].sort((a,b)=>b[1]-a[1]).slice(0,14));
 const runs=at=>{let r=[],p,a;for(let i=0;i<w;i++){
   const c=col(i,at);if(c!==p){if(i-a>26)r.push(a+'-'+(i-1)+':'+p);a=i;p=c;}
 }return r.join(' ')};
 for(let y of [416,460,470,512,600,670,700,797,899,942,1000,1110,1192,1254,1368,1420,1480,1520,1660,1720,1740,1780,2250])console.log('y',y,runs(y));
}
