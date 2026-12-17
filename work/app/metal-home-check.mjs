// Integration check for the stock 24B156 Home layout on the test phone.
// Inspect the presented canvas, independent of the guest and shader logs.
// These landmarks are deliberately only in the test, never the renderer.
export const stockHome=page=>stockScreen(page,'home');
export async function stockScreen(page,screen){
  const png=await page.locator('#screen').screenshot();
  return page.evaluate(async ([data,screen])=>{
    const image=await createImageBitmap(new Blob([Uint8Array.fromBase64(data)],{type:'image/png'}));
    const canvas=new OffscreenCanvas(280,606),ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0,280,606);image.close();
    const pixels=ctx.getImageData(0,0,280,606).data;
    const patch=(x,y,test,min=200,halfWidth=16)=>{
      let hits=0;
      for(let j=y-16;j<y+16;j++)for(let i=x-halfWidth;i<x+halfWidth;i++){
        const p=4*(j*280+i);
        if(test(pixels[p],pixels[p+1],pixels[p+2]))hits++;
      }
      return hits>min;
    };
    const green=(r,g,b)=>g>155&&g>r+55&&g>b+35;
    const blue=(r,g,b)=>b>175&&b>r+65&&b>g+18;
    const white=(r,g,b)=>Math.min(r,g,b)>210;
    const red=(r,g,b)=>r>190&&r>g+65&&r>b+35;
    const orange=(r,g,b)=>r>205&&g>90&&g<193&&b<95;
    const black=(r,g,b)=>Math.max(r,g,b)<15;
    if(screen==='lock'){
      // Wallpaper above the clock and behind the flashlight. The dock
      // replaces the blue patch with a green icon after unlocking.
      return patch(170,32,red)&&patch(44,562,blue)&&!patch(44,562,green);
    }
    if(screen==='clock'){
      // Include the label under the selected globe. At the visitor page's
      // responsive width the thin globe alone can lose pixels to scaling.
      const active=(r,g,b)=>r>165&&g>65&&g<195&&r>g+42&&g>b+26&&b<100;
      return patch(54,566,active,40,22)&&patch(48,90,white,60)&&
        patch(204,146,white,100,50)&&patch(204,215,white,100,50)&&patch(144,442,black,950);
    }
    if(screen==='stopwatch'){
      // Stopped timer digits, green start button and selected stopwatch.
      const start=(r,g,b)=>g>38&&g>r+20&&g>b+10;
      return patch(169,561,orange,65)&&patch(239,309,start,700)&&
        patch(87,138,white,30)&&patch(200,137,white,30)&&patch(144,442,black,950);
    }
    if(screen==='settings'){
      const ink=(r,g,b)=>Math.max(r,g,b)<90;
      // The shrinking Home grid can mimic the row colors. Require the
      // pale Settings header and background on both sides of the list.
      // The optional Ethernet row shifts Bluetooth down one position.
      return patch(155,57,white,950)&&patch(238,193,white,950)&&
        patch(38,192,white,920)&&patch(50,90,ink,55)&&patch(33,231,red,95)&&
        patch(33,268,blue,95)&&(patch(33,306,blue,95)||patch(33,343,blue,95))&&
        patch(200,150,white,650)&&patch(190,400,white,650);
    }
    if(screen==='panel'){
      const dim=(r,g,b)=>Math.max(r,g,b)<190;
      // Look for both sliders, the play icon and the dimmed backdrop.
      return patch(169,293,(r,g,b)=>r>210&&g>140&&b<70,20)&&
        patch(229,294,(r,g,b)=>r<70&&g>140&&b>200,20)&&
        patch(199,182,white,48)&&patch(130,496,dim,600);
    }
    return patch(44,211,green)&&patch(44,282,blue)&&patch(172,352,blue)&&
      patch(44,562,green)&&patch(172,562,green)&&patch(236,562,white)&&
      patch(111,282,white)&&patch(170,32,red);
  },[png.toString('base64'),screen]);
}

export async function dragScreen(page,from,to){
  const b=await page.locator('#screen').boundingBox();
  const point=f=>[b.x+b.width*(from[0]+(to[0]-from[0])*f),b.y+b.height*(from[1]+(to[1]-from[1])*f)];
  await page.mouse.move(...point(0));
  await page.mouse.down();
  for(let i=1;i<=16;i++){
    await page.mouse.move(...point(i/16));
    await page.waitForTimeout(35);
  }
  await page.mouse.up();
}
