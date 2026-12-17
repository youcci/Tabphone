from pathlib import Path
src=Path('milestone/run.mjs').read_text()
src=src.replace('SURF |MET |JIT |TRACE |','SURF |MET |JIT |TRACE |MOTION |DRAW |')
src=src.replace("          if(data.type==='end')","""          if(data.type==='motion') console.log('MOTION',Math.round(performance.now()),data.cancel?'cancel':data.expanding?'expand':'collapse',...(data.values||[]));
          if(data.type==='end')""")
src=src.replace('      const write=gpu.writeTexture,submit=gpu.submit;',"""      const write=gpu.writeTexture,submit=gpu.submit;
      const buffer=gpu.writeBuffer;
      let layer;
      gpu.writeBuffer=function(target,offset,data,...rest){
        if(target.label==='Layer geometry')layer=[screen.dataset.transition,...data];
        return buffer.call(this,target,offset,data,...rest);
      };""")
src=src.replace('        if(!pending)return;',"""        if(layer){
          const obs=layer;
          layer=null;
          this.onSubmittedWorkDone().then(()=>console.log('DRAW',performance.now().toFixed(2),...obs));
        }
        if(!pending)return;""")
Path('milestone/measure.mjs').write_text(src)
