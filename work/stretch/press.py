from pathlib import Path
src=Path('stretch/bench.mjs').read_text()
s=src.replace('let hash=0,changed=0;', 'let hash=0,changed=0,icon=0,dimmer=0,off=0;').replace('Math.abs(pixels[i+2]-last[i+2])>30)changed++;','''Math.abs(pixels[i+2]-last[i+2])>30){
              changed++;
              const x=i/4%100,y=Math.floor(i/400);
              if(x>52&&x<69&&y>=79&&y<=96){
                icon++;
                if(pixels[i]+pixels[i+1]+pixels[i+2]+30<last[i]+last[i+1]+last[i+2])dimmer++;
              }else off++;
            }''').replace('last=pixels;',"""if(live&&window.tapped)console.log('TRACE PIXELS',Math.round(performance.now()-Math.max(window.swiped||0,window.tapped)),kind,icon,dimmer,off);
          last=pixels;""").replace("if(data.type==='motion')console.log", """if(data.type==='frame'&&data.rebase)console.log('TRACE BRIDGE',...data.rebase);
          if(data.type==='motion')console.log""").replace("data.values?.map(v=>v.toFixed(3)).join(' ')", "data.values?.map(v=>v.toFixed(3)).join(' '),data.radius,!!data.release")
Path('stretch/press.mjs').write_text(s)
