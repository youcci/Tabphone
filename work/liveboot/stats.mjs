// Integration check for the stock 24B156 Home layout on the test phone.
// Inspect the presented canvas, independent of the guest and shader logs.
// These landmarks are deliberately only in the test, never the renderer.
export async function stockHome(page){
  const png=await page.locator('#screen').screenshot();
  return page.evaluate(async data=>{
    const image=await createImageBitmap(new Blob([Uint8Array.fromBase64(data)],{type:'image/png'}));
    const canvas=new OffscreenCanvas(280,606),ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0,280,606);image.close();
    const pixels=ctx.getImageData(0,0,280,606).data;
    const patch=(x,y,test)=>{
      let hits=0;
      for(let j=y-16;j<y+16;j++)for(let i=x-16;i<x+16;i++){
        const p=4*(j*280+i);
        if(test(pixels[p],pixels[p+1],pixels[p+2]))hits++;
      }
      return hits;
    };
    const green=(r,g,b)=>g>155&&g>r+55&&g>b+35;
    const blue=(r,g,b)=>b>175&&b>r+65&&b>g+18;
    const white=(r,g,b)=>Math.min(r,g,b)>210;
    const red=(r,g,b)=>r>190&&r>g+65&&r>b+35;
    return [patch(44,211,green),patch(44,282,blue),patch(172,352,blue),
      patch(44,562,green),patch(172,562,green),patch(236,562,white),
      patch(111,282,white),patch(142,68,red),patch(170,32,red),patch(232,30,red)];
  },png.toString('base64'));
}
