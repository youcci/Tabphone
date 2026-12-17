// The software guest flattens several UIKit materials into opaque system
// colors. Recognize a small set of shapes on the *current* resolved frame.
// Color alone is never sufficient. Extra capsules require verified samples.
export const BAR=1, SEARCH=2, SELECTION=3, MODULE=4, PLATTER=5;
export const materialColors=[0,0xf2f2f7,0x1c1c1e,0x636366,0x3a3a3c,0xd1d1d6];

export function samples(frame){
  const {w,h,backdrop}=frame;
  if(frame.command!=='SwapEnd'||frame.format!=='bgra8unorm'||!backdrop||
     backdrop.byteLength!==4*Math.ceil(w/8)*Math.ceil(h/8))return;
  return new Uint32Array(backdrop);
}


const LIGHT=0xf2f2f7, DARK=0x1c1c1e, TILE=0x636366;
const swap=c=>((c&255)<<16)|(c&0xff00)|((c>>16)&255);
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(x,hi));

export class MaterialScanner {
  // A coarse connected-component scan followed by full-resolution edge
  // checks. Keep the queue bounded even on a large uniform surface.
  scan(frame,previous){
    const {w,h,format,pixels,stride=w*4}=frame;
    const field=samples(frame);
    const extended=!!field||previous?.some(p=>p.kind===PLATTER);
    const portrait=h>=1.6*w&&h<=2.6*w&&w<=2048;
    if(w<300||h<300||w>4096||h>4096||(!portrait&&(!extended||h<w*.35||h>w*2.6))||
       (format&&format!=='rgba8unorm'&&format!=='bgra8unorm')||
       stride<w*4||stride%4||pixels.byteLength<stride*(h-1)+w*4||pixels.byteLength%4)return [];
    const step=Math.round(w/168),offset=step>>1;
    const nx=Math.floor(w/step),ny=Math.floor(h/step),pitch=stride/4;
    const words=new Uint32Array(pixels),convert=format==='bgra8unorm'?c=>c:swap;
    const light=convert(LIGHT),dark=convert(DARK),tile=convert(TILE);
    const selectedLight=convert(0xd1d1d6),selectedDark=convert(0x3a3a3c);
    const at=(x,y)=>words[y*pitch+x]&0xffffff;
    const size=nx*ny;
    if(!this.keys||this.keys.length<size){
      this.keys=new Uint8Array(size);
      this.queue=new Uint32Array(size);
    }
    const {keys,queue}=this;
    let hits=0;
    for(let y=0,k=0;y<ny;y++){
      let i=(offset+y*step)*pitch+offset;
      for(let x=0;x<nx;x++,k++,i+=step){
        const c=words[i]&0xffffff;
        const key=c===tile?1:!extended&&y<ny*.69?0:c===light?2:c===dark?3:c===selectedDark?4:c===selectedLight?5:0;
        keys[k]=key;
        if(key)hits++;
      }
    }
    if(hits<100)return [];
    const colors=[0,tile,light,dark,selectedDark,selectedLight];
    const found=[];
    for(let seed=0;seed<size;seed++){
      const key=keys[seed];
      if(!key)continue;
      let l=nx,r=0,t=ny,b=0,count=1;
      queue[0]=seed;
      keys[seed]=0;
      for(let j=0;j<count;j++){
        const i=queue[j],x=i%nx,y=i/nx|0;
        l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
        if(x>0&&keys[i-1]===key){keys[i-1]=0;queue[count++]=i-1;}
        if(x+1<nx&&keys[i+1]===key){keys[i+1]=0;queue[count++]=i+1;}
        if(y>0&&keys[i-nx]===key){keys[i-nx]=0;queue[count++]=i-nx;}
        if(y+1<ny&&keys[i+nx]===key){keys[i+nx]=0;queue[count++]=i+nx;}
      }
      const cols=r-l+1,rows=b-t+1;
      if(l===0||t===0||b===ny-1||r===nx-1||count<100||count<.28*cols*rows)continue;
      const ww=cols/nx,hh=rows/nx;
      let kind;
      if(key===1){
        if(Math.min(ww,hh)<.12||Math.max(ww,hh)>.48||b>ny*.92)continue;
        kind=MODULE;
      }else if(key>=4){
        if(ww<.11||ww>.43||hh<.07||hh>.215||ww<hh*.95)continue;
        kind=SELECTION;
      }else{
        const bottom=portrait&&Math.abs(l+r+1-nx)<=nx*.035&&t>=ny*.72;
        if(bottom&&ww>.66&&ww<.98&&hh>.105&&hh<.37&&t>ny*.78)kind=BAR;
        else if(bottom&&ww>.13&&ww<.48&&hh>.044&&hh<.15&&ww>1.55*hh)kind=SEARCH;
        else if(extended&&ww>.12&&ww<.98&&hh>.043&&hh<.21&&ww>1.65*hh)kind=PLATTER;
        else continue;
      }
      const target=colors[key];
      const rect=refine(at,target,l*step+offset,t*step+offset,r*step+offset,b*step+offset,step);
      if(rect)found.push({...rect,kind,color:convert(target)});
    }
    const modules=found.filter(v=>v.kind===MODULE);
    if(modules.length>=4&&modules.length<=24&&modules.some(v=>v.x<w*.4)&&modules.some(v=>v.x>w*.6)){
      // The software Control Center dims the underlying app by 7/8.
      // Require a dimmed perimeter too, excluding ordinary grids and icons.
      let dim=0;
      for(let j=0;j<20;j++){
        const c=at(j%2?w-4:3,Math.floor(h*(.16+.034*j)));
        if((c&255)<=36&&((c>>8)&255)<=36&&(c>>16)<=36)dim++;
      }
      if(dim>=17)return modules;
    }
    const bar=found.find(v=>v.kind===BAR);
    const result=bar?[bar]:[];
    const pitch8=Math.ceil(w/8);
    const confirmed=v=>{
      if(!extended||v.exponent>3.5)return false;
      if(previous?.some(p=>p.kind===PLATTER&&p.color===v.color&&p.x===v.x&&p.y===v.y&&p.w===v.w&&p.h===v.h))return true;
      if(!field)return false;
      let hits=0;
      const tag=materialColors.indexOf(v.color);
      for(let y=v.y>>3;y*8<v.y+v.h;y++)for(let x=v.x>>3;x*8<v.x+v.w;x++){
        if(field[y*pitch8+x]>>>24===tag)hits++;
      }
      return hits>=Math.max(12,v.w*v.h*.18/64);
    };
    for(const v of found){
      if(bar&&v.kind===SEARCH&&v.color===bar.color&&v.y+v.h<bar.y&&bar.y-v.y<.24*w&&bar.h>.2*w)
        result.push(v);
      else if((v.kind===PLATTER||v.kind===SEARCH)&&confirmed(v))result.push({...v,kind:PLATTER});
      if(bar&&v.kind===SELECTION&&v.color===(bar.color===LIGHT?0xd1d1d6:0x3a3a3c)&&
         v.x>bar.x&&v.x+v.w<bar.x+bar.w&&v.y>bar.y&&v.y+v.h<bar.y+bar.h&&
         Math.abs(v.y+v.h*.5-bar.y-bar.h*.5)<step&&v.h>.69*bar.h)
        result.push(v);
    }
    return result.slice(0,24);
  }
}

// Locate straight edges to the pixel. Then measure all four corner
// diagonals to distinguish a capsule or continuous corner from a box.
function refine(at,key,left,top,right,bottom,step){
  function edge(a,b,c,dir,vertical){
    let best=-step-1;
    for(let j=-4;j<=4;j++){
      const pos=Math.round((a+b)*.5+(b-a)*j*.025);
      for(let k=step;k>best;k--){
        const v=c+k*dir;
        if((vertical?at(pos,v):at(v,pos))===key){best=k;break;}
      }
    }
    return c+best*dir;
  }
  const x=edge(top,bottom,left,-1,false),y=edge(left,right,top,-1,true);
  const x2=edge(top,bottom,right,1,false),y2=edge(left,right,bottom,1,true);
  const w=x2-x+1,h=y2-y+1,rad=Math.min(w,h)*.5;
  if(rad<5)return;
  const cuts=[];
  for(const [u,dx] of [[x,1],[x2,-1]])for(const [v,dy] of [[y,1],[y2,-1]]){
    let n=0;
    while(n<rad*.40&&at(u+dx*n,v+dy*n)!==key)n++;
    if(n<rad*.065||n>=rad*.40)return;
    cuts.push(n);
  }
  if(Math.max(...cuts)-Math.min(...cuts)>Math.max(3,rad*.06))return;
  const inset=cuts.reduce((a,b)=>a+b)/4;
  const exponent=clamp(-Math.LN2/Math.log1p(-inset/rad),1.85,6);
  return {x,y,w,h,exponent};
}
