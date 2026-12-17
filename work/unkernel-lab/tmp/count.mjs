// SPDX-License-Identifier: AGPL-3.0-only
// This additional test can recognize a settled stock icon grid without
// certifying the wallpaper. Never import it into the browser application.
export async function visibleGrid(page){
  const png=await page.locator('#screen').screenshot();
  return page.evaluate(async data=>{
    const bitmap=await createImageBitmap(new Blob([Uint8Array.fromBase64(data)],{type:'image/png'}));
    const ctx=new OffscreenCanvas(280,606).getContext('2d');
    ctx.drawImage(bitmap,0,0,280,606);
    bitmap.close();
    const pixels=ctx.getImageData(0,0,280,606).data;
    const green=(r,g,b)=>g>145&&g>r+55&&g>b+35;
    const blue=(r,g,b)=>b>175&&b>r+65&&b>g+18;
    const white=(r,g,b)=>Math.min(r,g,b)>210;
    const black=(r,g,b)=>Math.max(r,g,b)<35;
    const red=(r,g,b)=>r>190&&r>g+45&&r>b+30;
    // FaceTime, Calendar, Mail, Clock, App Store, Games and the four dock icons.
    return [[44,211,green,160],[111,211,white,200],[44,282,blue,150],[172,282,black,240],
      [172,352,blue,150],[233,352,red,260],[44,562,green,170],[109,562,blue,130],
      [172,562,green,190],[236,562,white,200]].map(([x,y,test,min])=>{
        let hits=0;
        for(let j=y-16;j<y+16;j++)for(let i=x-16;i<x+16;i++){
          const p=(j*280+i)*4;
          if(test(pixels[p],pixels[p+1],pixels[p+2]))hits++;
        }
        return hits;
      });
  },png.toString('base64'));
}
