from pathlib import Path
import subprocess as sp
app=Path('app')
folder=Path('sprint-app')
folder.mkdir(exist_ok=True)
for path in app.iterdir():
 if path.is_file():(folder/path.name).write_bytes(path.read_bytes())
s=(app/'worker.mjs').read_text().replace('threshold:96,batch:24','threshold:24,batch:48')
s=s.replace('const send = (message, transfer=[]) => self.postMessage(message, transfer);', '''function send(message,transfer=[]){
  if(message.type==='motion'||message.command==='SwapEnd'||message.type==='boundary'){
    const c=swaps?.vetro_blend_counts()??0n;
    message.probe={stats:Array.from(new BigUint64Array(swaps.memory.buffer,swaps.vetro_observed(),128),Number),at:performance.timeOrigin+performance.now(),steps:executed(),time:Number(machine.guestNs)/1e9,gpu:Number(c>>32n),cpu:Number(c&0xffffffffn)};
  }
  self.postMessage(message,transfer);
}''')
s=s.replace("  if(data.type==='input') {","  if(data.type==='input') {\n    if(data.swipe||data.phase===0)send({type:'boundary'});")
(folder/'worker.mjs').write_text(s)
sp.run(['node',str(folder/'build.mjs'),'../stretch/runphase.html'],check=True)
s=Path('stretch/qa.mjs').read_text()
s=s.replace('    window.delivery=[];', '    window.delivery=[];window.traces=[];')
s=s.replace("          if(data.type==='metrics')", """          if(data.probe){
            const t=data.probe;
            t.at-=performance.timeOrigin;
            t.kind=data.command??data.type;
            t.expand=data.expanding;
            t.values=data.values?.map(v=>+v.toFixed(5));
            t.mode=data.release?'release':data.drag?'drag':data.model?'model':data.cancel?'cancel':data.rebase?'rebase':'';
            window.traces.push(t);
          }
          if(data.type==='metrics')""")
s=s.replace('        const movement=await page.evaluate(()=>window.movement);','''        const movement=await page.evaluate(()=>window.movement);
        const traces=await page.evaluate(()=>window.traces);
        ''').replace('          sample[kind]=+fps.toFixed(2);','''          const list=traces.filter(t=>t.at>=start&&t.at<=end);
          const input=list.find(t=>t.kind==='boundary');
          const moves=list.filter(t=>t.kind==='motion'&&t.values);
          const final=list.findLast(t=>t.kind==='SwapEnd');
          const metrics=t=>input&&t?[Math.round(t.at-start),Math.round((t.steps-input.steps)/1e6),Math.round((t.time-input.time)*1000),t.cpu-input.cpu,t.gpu-input.gpu]:[];
          console.log('COUNTERS',kind,JSON.stringify([input,moves[0],moves.at(-1),final].map(t=>t?.stats)));
          console.log('PHASE',kind,JSON.stringify([metrics(moves[0]),metrics(moves.at(-1)),metrics(final)]));
          const timeline=list.map(t=>[Math.round(t.at-start),t.kind,t.mode,...(t.values||[])]);
          const frameTimes=draws.map(t=>[Math.round(t.at-start),Math.round(t.submitted-start),t.hash,t.live]);
          console.log('TIMELINE',kind,JSON.stringify({timeline,frameTimes}));
          for(let j=1;j<frames.length;j++)if(frames[j].at-frames[j-1].at>25){
            const prev=frames[j-1].at,next=frames[j].at;
            console.log('PAUSE',kind,Math.round(prev-start),Math.round(next-start),draws.filter(t=>t.at>prev&&t.at<next).length,'unchanged',JSON.stringify(timeline.filter(([t])=>t>prev-start-550&&t<next-start+30)));
          }
          sample[kind]=+fps.toFixed(2);''')
Path('sprint/runphase.mjs').write_text(s)
d=folder/'display.mjs'
s=d.read_text().replace('    if(changed||!this.layers?.rebase(frame.rebase,frame))this.layers?.cancel();', '''    const active=this.layers?.current;
    const kept=!changed&&this.layers?.rebase(frame.rebase,frame);
    if(active)window.traces?.push({at:performance.now(),kind:'upload',mode:kept?'kept':frame.rebase?'mismatch':'noPose',values:[...active,...(frame.rebase||[])].map(v=>+v.toFixed(5))});
    if(!kept)this.layers?.cancel();''')
d.write_text(s)
sp.run(['node',str(folder/'build.mjs'),'../stretch/runphase.html'],check=True)
