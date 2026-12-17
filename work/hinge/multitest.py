from pathlib import Path
src=Path('sprint/draw.py').read_text().replace('runphase.html','third.html').replace('sprint/runphase.mjs','hinge/third.mjs')
exec(src)
d=folder/'display.mjs'
s=d.read_text().replace('import {Layers}', 'import {Layers,samePlane}').replace('    const kept=', '''    if(active && !this.layers.expanding){
      const samples=[this.layers.origin,...(frame.debug || [])].map(p=>p&&[p.map(v=>+v.toFixed(5)),samePlane(this.last,frame,this.layers.origin,p)]);
      console.log("PLANE",JSON.stringify([Math.round(performance.now()-window.swiped),samples]));
    }
    const kept=''')
d.write_text(s)
d=folder/'worker.mjs'
s=d.read_text().replace('    message.rebase=motion.swap(message);','''    const plane=row=>row&&[row[0],row[1],row[3],row[4]];
    message.debug=[plane(motion.drag?.values),plane(motion.previous),plane(motion.closing?.values)];
    message.rebase=motion.swap(message);''')
d.write_text(s)
p=Path('hinge/third.mjs')
p.write_text(p.read_text().replace("  page.on('console',msg=>{","  page.on('console',msg=>{\n    if(msg.text().startsWith('PLANE'))console.log(msg.text());"))
sp.run(['node',str(folder/'build.mjs'),'../stretch/third.html'],check=True)
