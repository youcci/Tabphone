// Synthetic guest surfaces for the scanner and the browser tests.
export function surface(background=0x168dd8,format,extra=0) {
  const w=390,h=844,pitch=w+extra;
  const encode=c=>0xff000000|(format==='bgra8unorm'?c:
    ((c&255)<<16)|(c&0xff00)|((c>>16)&255));
  const data=new Uint32Array(pitch*h).fill(encode(background));
  const box=(x,y,width,height,color,r=Math.min(width,height)/2)=>{
    const word=encode(color);
    for(let i=0;i<height;i++)for(let j=0;j<width;j++){
      const dx=Math.max(0,Math.abs(j+.5-width/2)-width/2+r);
      const dy=Math.max(0,Math.abs(i+.5-height/2)-height/2+r);
      if(dx*dx+dy*dy<=r*r)data[(y+i)*pitch+x+j]=word;
    }
  };
  return {box,frame:{w,h,stride:pitch*4,format,pixels:data.buffer}};
}
export function home(background,format,extra){
  const {box,frame}=surface(background,format,extra);
  box(12,736,366,96,0xf2f2f7);
  box(156,688,78,30,0xf2f2f7);
  box(192,699,6,8,0xffffff,0);
  box(44,762,44,44,0x22cf54,9);
  return frame;
}

// Packed RGB in the low bytes and a material identifier in the high byte.
export function withBackdrop(frame,cell){
  const grid=new Uint32Array(Math.ceil(frame.w/8)*Math.ceil(frame.h/8)).fill(cell);
  return {...frame,command:'SwapEnd',swap:1,surface:1,backdrop:grid.buffer};
}
