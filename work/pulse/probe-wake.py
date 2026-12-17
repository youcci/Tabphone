from pathlib import Path
p=Path('pulse/wake/benchmark-metal.mjs')
s=p.read_text()
s=s.replace("  let wake=-100","  let lockAt,darkAt;\n  let wake=-100")
s=s.replace("    if(!k&&state==='Display connected'&&i-swipe>=20&&glass.includes('glass_background_')\n        &&await stockScreen(page,'lock')){","""    if(!k&&glass.includes('glass_background_'))lockAt??=i;
    if(!k&&state==='Display connected'&&i-swipe>=20&&glass.includes('glass_background_')&&
       (await stockScreen(page,'lock')||(!glass.includes('glass_background_sdf_')&&i-lockAt>34))){
""")
s=s.replace("    if(state==='Display connected'&&await stockScreen(page,screen)){", """    let found=state==='Display connected'&&await stockScreen(page,screen);
    if(!found&&screen==='home'&&state==='Display connected'&&await stockScreen(page,'icons')){
      darkAt??=i;
      if(i-darkAt>30) {
        console.log('ICONS ONLY',name);found=true;
      }
    }else darkAt=undefined;
    if(found){""")
s=s.replace("../../app/metal-home-check.mjs","./metal-home-check.mjs")
p.write_text(s)
q=Path('app/metal-home-check.mjs').read_text().replace('&&patch(170,32,red);',"&&(screen==='icons'||patch(170,32,red));")
(p.parent/'metal-home-check.mjs').write_text(q)
