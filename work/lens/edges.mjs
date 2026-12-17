import fs from 'node:fs';
for(const name of process.argv.slice(2)){
 const base='lens/'+name;
 const {w,h,stride=w*4,format}=JSON.parse(fs.readFileSync(base+'.json'));
 const bytes=fs.readFileSync(base+'.bin');
 const col=(x,y)=>(bytes.readUInt32LE(stride*y+4*x)&0xffffff).toString(16).padStart(6,'0');
 for(let [color,y0,y1] of name.includes('clock')?[['1c1c1e',2283,2469],['3a3a3c',2295,2457]]:[['f2f2f7',2064,2154],['f2f2f7',2208,2496]]){
   const spans=[];
   for(let j=0;j<=16;j++){
     let y=y0+Math.round(j*(y1-y0)/32);
     let l=0,r=w-1;while(l<w&&col(l,y)!==color)l++;
     while(r>0&&col(r,y)!==color)r--;
     spans.push((y-y0)+':'+l+'-'+r);
   }
   console.log(name,y0,spans.join(' '));
 }
}
