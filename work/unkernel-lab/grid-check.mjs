// SPDX-License-Identifier: AGPL-3.0-only
// Independently identify stock icons and wallpaper. The top strip of the
// wallpaper is burgundy in this build. Never import this into the application.
export async function gridState(page){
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
    const red=(r,g,b)=>r>190&&r>g+45&&r>b+30;
    const patch=([x,y,test,min,radius=16])=>{
      let hits=0;
      for(let j=y-radius;j<y+radius;j++)for(let i=x-radius;i<x+radius;i++){
        const p=(j*280+i)*4;
        if(test(pixels[p],pixels[p+1],pixels[p+2]))hits++;
      }
      return hits>min;
    };
    // FaceTime, Calendar, Mail, Clock, App Store, Games and the four dock icons.
    const dock=[[44,562,green,170],[109,562,blue,130],[172,562,green,190],[236,562,white,200]].every(patch);
    const icons=dock&&[[44,211,green,160],[111,211,white,200],[44,282,blue,150],[172,282,white,300],
      [172,352,blue,150],[233,352,red,260]].every(patch);
    // Between the widgets and above the dock, away from Search and the icons.
    const violet=(r,g,b)=>r>90&&b>185&&b>g+50&&b>r+30;
    const cyan=(r,g,b)=>g>180&&b>200&&g>r+70;
    const wallpaper=[[140,130,red,85,6],[42,488,violet,250,11],[238,493,cyan,250,11]].every(patch);
    // Date, flashlight and camera are present with either wallpaper. A
    // spinner can receive glass draws while the Lock Screen is still loading.
    // The white Calendar widget and the two ends of the dock can match
    // all three patches while SpringBoard is still loading other icons.
    const locked=!dock&&[[140,74,white,24,16],[55,549,white,32,14],[226,549,white,45,14]].every(patch);
    return {icons,wallpaper,locked};
  },png.toString('base64'));
}
