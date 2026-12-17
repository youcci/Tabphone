from pathlib import Path
src=Path('lens/control.mjs').read_text()
s=src[:src.index('async function shot')]+"""
const stats=new Map();
page.on('console',m=>{
  const text=m.text();
  if(text.startsWith('PROBE ')){
    const packet=JSON.parse(text.slice(6));
    for(let i=0;i<packet.length;i+=9){
      let key=packet.slice(i,i+4).join(',');
      const totals=stats.get(key)||[0,0,0,0];
      for(let j=0;j<4;j++)totals[j]+=packet[i+4+j];
      stats.set(key,totals);
    }
  }else if(text.startsWith('DRAWS '))console.log(text);
});
async function shot(name){
  log(name,'k,w,h,pitch => calls,pixels,gray,opaque');
  console.log([...stats].sort((a,b)=>b[1][1]-a[1][1]).slice(0,20).map(([k,v])=>k+' => '+v.join(',')).join('\\n'));
  stats.clear();
  await screen.screenshot({path:'capture/'+tag+'-'+name+'.png'});
}
""" +src[src.index('try{\n  await screen.waitFor'):]
s=s.replace("  const b=await screen.boundingBox();","  await shot('home');\n  const b=await screen.boundingBox();")
s=s.replace('  await drag(.005,.65,680);',"""  if(mode==='clock')await page.mouse.click(b.x+.61*b.width,b.y+.46*b.height,{delay:70});
  else await drag(.005,.65,680);""")
Path('capture/trace.mjs').write_text(s)
