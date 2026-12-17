from pathlib import Path
src=Path('curve/qa.mjs').read_text().replace('    window.delivery=[];', '    window.delivery=[];window.historyFrames=[];').replace("          if(data.type==='metrics')", """          if(data.type==='motion'||data.command==='SwapEnd'){
            window.historyFrames.push({at:performance.now(),kind:data.command??data.type,pose:data.values?.map(v=>+v.toFixed(5)),
              mode:data.release?'release':data.drag?'drag':data.model?'model':data.cancel?'cancel':data.rebase?'rebase':''});
          }
          if(data.type==='metrics')""")
src=src.replace('        const movement=await page.evaluate(()=>window.movement);','''        const movement=await page.evaluate(()=>window.movement);
        const history=await page.evaluate(()=>window.historyFrames);''').replace('          sample[kind]=+fps.toFixed(2);','''          const events=history.filter(e=>e.at>=start&&e.at<=end).map(e=>[Math.round(e.at-start),e.kind,e.mode,e.pose]);
          const moments=interval.map(t=>[Math.round(t.at-start),Math.round(t.submitted-start),t.hash,t.live,t.kind]);
          console.log('TRACE',kind,JSON.stringify({events,moments}));
          sample[kind]=+fps.toFixed(2);''')
Path('relay/qa.mjs').write_text(src)
