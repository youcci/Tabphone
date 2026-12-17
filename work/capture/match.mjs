import {frame} from '../lens/analyze.mjs';
function fingerprint(f,x,y){
 let {stride=f.w*4,format,pixels}=f;
 let at=stride*y+4*x,c=new DataView(pixels).getUint32(at,true)&0xffffff;
 return format==='bgra8unorm'?[c>>16,(c>>8)&255,c&255]:[c&255,(c>>8)&255,c>>16];
}
function compare(a,b){
 let h=[];
 let metric=0,all=0,inliers=0;
 for(let y=16;y<a.h;y+=32)for(let x=16;x<a.w;x+=32){
  let fg=fingerprint(b,x,y);
  if(Math.max(...fg)>36)continue;
  const bg=fingerprint(a,x,y);all++;
  if(Math.max(...fg.map((v,i)=>Math.abs(v-Math.round(bg[i]/8))))<=1)inliers++;
  for(let i=0;i<3;i++){let d=fg[i]-Math.round(bg[i]/8);if(!d)metric++;h[d]=(h[d]||0)+1;}
 }
 console.log(all,inliers,metric/(3*all),Object.entries(h).sort((a,b)=>b[1]-a[1]).slice(0,6));
}
for(const src of ['live-home','live-clock','live-second'])for(const dst of ['ccfinal-center','ccfinal-settled','ctrl-settled']){console.log(src,dst);compare(frame(src),frame(dst));}
