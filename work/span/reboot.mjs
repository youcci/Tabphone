// Optional Clock round trip for the compact Home Screen used in testing.
// Run against the local launcher's --serve-test URL and a trusted checkpoint.
// No guest screenshots or logs are written. One app session, no external traffic.
// CYCLES repeats the same input sequence without resetting the JIT.
import {chromium} from 'playwright-core';
import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// REALTIME checks every round trip, including the first after resume.
const realtime=process.env.REALTIME==='1';
const dragHome=process.env.DRAG_HOME==='1';
if(dragHome)assert.notEqual(process.env.DRAG,'1','Choose a single drag test');
const cycles=Number(process.env.CYCLES??(realtime?3:1));
assert.ok(Number.isSafeInteger(cycles)&&cycles>0,'Expected a positive cycle count');
if(process.env.DRAG==='1')assert.equal(cycles,1,'Repeat the Clock sequence without DRAG');
const [url,folder,saved]=process.argv.slice(2);
assert.ok(/^http:\/\/127\.0\.0\.1:\d+\//.test(url)&&folder&&saved,
  'Usage: node app/measure.mjs LOOPBACK_URL INPUT_DIRECTORY HOME_CHECKPOINT');
const files=['Image','rootfs.img','data.img'].map(name=>path.resolve(folder,name)).concat(path.resolve(saved));
const stamps=()=>files.map(f=>fs.statSync(f).mtimeMs);
const before=stamps();
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage({viewport:{width:1376,height:882}});
  const requests=[];
  page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
  const handoffs=[];
  page.on('console',msg=>{
    if(msg.text().startsWith('Input handoff')){
      console.log(msg.text());
      handoffs.push(Number(msg.text().split(' ')[3]));
    }
  });
  await page.goto(url);
  await page.setInputFiles('#picker',files);
  const gate=realtime||process.env.MILESTONE==='1';
  const measure=gate||process.env.LAYERS==='1';
  const failures=[];
  const results=[];
  if(measure)assert.notEqual(process.env.DRAG,'1','Use the Clock round trip for layer measurements');
  await page.evaluate(({measureLayers,realtime})=>{
    // This listener times posting to the emulator thread only. No input
    // acknowledgement is treated as an iOS frame.
    const source=document.getElementById('worker');
    const listener="addEventListener('message',e=>{if(e.data.type==='input')console.log('Input handoff',e.data.phase??'swipe',(performance.timeOrigin+performance.now()-e.data.at).toFixed(2),'ms')});\n";
    const timer=`
      const forward=self.postMessage.bind(self);
      self.postMessage=(d,...rest)=>{
        if(d?.command==='SwapEnd'||(d?.type==='motion'&&d.values))
          d.sentAt=performance.timeOrigin+performance.now();
        forward(d,...rest);
      };
    `;
    source.textContent=btoa(timer+listener+atob(source.textContent));
    const stamps=new WeakMap();
    window.delivery=[];
    window.geometry=[];
    window.directWrites=0;
    // Register before the app sets onmessage. Associate timestamps by
    // transferred buffer identity so overlapping swaps cannot be mixed up.
    window.Worker=class extends Worker{
      constructor(...args){
        super(...args);
        this.addEventListener('message',({data})=>{
          if(data.type==='metrics')window.guestSample={steps:data.steps,time:data.seconds};
          if(realtime&&data.type==='motion'&&data.values&&data.sentAt){
            // Only transfer times and direction are needed for attribution.
            window.geometry.push({kind:data.expanding?'expand':'collapse',posted:data.sentAt-performance.timeOrigin});
          }
          if(data.command==='SwapEnd')stamps.set(data.pixels,data.sentAt);
        });
      }
    };
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...rest){
      if(data.type==='input')data.at=performance.timeOrigin+performance.now();
      return post.call(this,data,...rest);
    };
    const screen=document.getElementById('screen');
    // Observe the actual frame sent to the active renderer. Never claim
    // a 2D context on a WebGPU canvas. Wait for the GPU queue on that path.
    const proto=CanvasRenderingContext2D.prototype;
    const paint=proto.putImageData;
    proto.putImageData=function(image,...rest){
      paint.call(this,image,...rest);
      if(this.canvas.id==='screen')observe(image,performance.now());
    };
    if(window.GPUQueue){
      const gpu=GPUQueue.prototype;
      const write=gpu.writeTexture,submit=gpu.submit;
      let pending,layer,sample;
      // Optional readback test only. Hash a downsample of the presented
      // canvas and time completion separately from authoritative swaps.
      if(measureLayers){
        window.movement=[];
        const sampler=new OffscreenCanvas(100,216).getContext('2d',{willReadFrequently:true});
        const buffer=gpu.writeBuffer;
        let last;
        sample=(queue,kind,live)=>{
          sampler.drawImage(screen,0,0,100,216);
          const pixels=sampler.getImageData(0,0,100,216).data;
          let hash=0,changed=0,dimmer=0;
          // Exclude the status bar and bottom indicator from the
          // response measurement. Ignore isolated pixels and quantization.
          for(let i=0;i<pixels.length;i+=4){
            for(let c=0;c<3;c++)hash=Math.imul(hash^pixels[i+c],0x01000193);
            if(last&&i>=400*13&&i<400*208&&
               Math.abs(pixels[i]-last[i])+Math.abs(pixels[i+1]-last[i+1])+
               Math.abs(pixels[i+2]-last[i+2])>30){
              changed++;
              // Separate evidence of a guest-drawn Clock press. Count
              // darkening confined to the tapped icon on the tested grid.
              // It must never qualify as a transition or the endpoint.
              const x=i/4%100,y=Math.floor(i/400);
              if(live&&!kind&&x>=53&&x<=68&&y>=79&&y<=96&&
                 pixels[i]+pixels[i+1]+pixels[i+2]+30<last[i]+last[i+1]+last[i+2])dimmer++;
            }
          }
          last=pixels;
          const submitted=performance.now();
          queue.onSubmittedWorkDone().then(()=>window.movement.push({
            submitted,at:performance.now(),kind,hash,live,changed,dimmer
          }));
        };
        gpu.writeBuffer=function(target,...rest){
          if(target.label==='Layer geometry')layer=screen.dataset.transition;
          return buffer.call(this,target,...rest);
        };
      }
      gpu.writeTexture=function(target,data,layout,size){
        write.call(this,target,data,layout,size);
        const format=target.texture.format;
        const half=format==='rgba16float';
        if(half||format==='bgra8unorm')window.directWrites++;
        pending={sent:stamps.get(data),data:half?new Float16Array(data):new Uint8Array(data),width:size[0],
                 height:size[1],pitch:layout.bytesPerRow/(half?2:1),format};
      };
      gpu.submit=function(commands){
        submit.call(this,commands);
        if(layer||realtime&&pending?.sent)sample(this,layer,!!pending?.sent);
        layer=null;
        if(!pending)return;
        const frame=pending;
        pending=null;
        const result=classify(frame);
        const sent=frame.sent;
        this.onSubmittedWorkDone().then(()=>{
          const at=performance.now();
          if(sent)window.delivery.push(performance.timeOrigin+at-sent);
          if(!realtime||sent)record(result,at,realtime?sent-performance.timeOrigin:undefined);
        });
      };
    }
    function observe(frame,at){record(classify(frame),at);}
    window.framesSeen=[];
    function classify(pixels){
      let dark=0,white=0,red=0,n=0;
      for(let y=9;y<pixels.height;y+=11)for(let x=3;x<pixels.width;x+=11){
        const i=y*(pixels.pitch||pixels.width*4)+x*4;
        const bgra=pixels.format==='bgra8unorm',scale=pixels.format==='rgba16float'?255:1;
        const r=pixels.data[i+(bgra?2:0)]*scale,g=pixels.data[i+1]*scale,b=pixels.data[i+(bgra?0:2)]*scale;
        if(r+g+b<95)dark++;
        if(r+g+b>740)white++;
        if(r>230&&g<90&&b<85)red++;
        n++;
      }
      return {clock:dark/n>.86&&dark/n<.99&&white/n>.01,
        home:dark/n<.04&&white/n>.15&&red/n>.05};
    }
    function record(result,at,posted){window.framesSeen.push({at,posted,guest:window.guestSample,...result});}
    screen.parentElement.addEventListener('pointerdown',()=>{
      if(window.dragHome){
        window.swiped=performance.now();
        window.beforeSwipe=window.guestSample;
      }else{
        window.tapped=performance.now();
        window.beforeTap=window.guestSample;
      }
    });
    document.querySelector('[data-key="swipe"]').addEventListener(realtime?'pointerdown':'click',()=>{window.swiped=performance.now();window.beforeSwipe=window.guestSample});
  },{measureLayers:measure,realtime});
  const wait=async key=>{
    const f=await page.waitForFunction(k=>{
      const start=k==='clock'?window.tapped:window.swiped;
      // An old swap already in the GPU queue when the user touched the
      // screen cannot be the guest's answer to that touch.
      const frame=window.framesSeen.find(f=>(f.posted??f.at)>=start&&f[k]);
      if(!frame)return;
      const before=k==='clock'?window.beforeTap:window.beforeSwipe;
      const after=frame.guest;
      // The counters are sampled periodically. Only the GPU/paint
      // completion timestamps above determine the wall-time result.
      const estimate=before&&after?{
        guestSeconds:+(after.time-before.time).toFixed(2),
        millionInstructions:Math.round((after.steps-before.steps)/1e6)
      }:null;
      return {start,end:frame.at,posted:frame.posted,seconds:(frame.at-start)/1000,estimate};
    },key,{timeout:240000});
    const timing=await f.jsonValue();
    console.log(key,'frame candidate after',timing.seconds.toFixed(3),'s');
    if(timing.estimate)console.log('Approximate guest work',timing.estimate);
    const limit=realtime?(key==='clock'?2:1):10;
    if(gate&&timing.seconds>=limit)failures.push(key+' took at least '+limit+' seconds');
    return timing;
  };
  await page.click('#start');
  await page.waitForFunction(()=>window.framesSeen[0]?.home,undefined,{timeout:30000});
  const screen=page.locator('#screen');
  const panel=await screen.evaluate(c=>({...c.dataset}));
  console.log('Display',panel.backend,panel.w,panel.h);
  if(process.env.WEBGPU==='1')assert.equal(panel.backend,'WebGPU');
  assert.equal(panel.w,'640');
  assert.equal(panel.h,'1384');
  await page.waitForTimeout(2000);
  const b=await screen.boundingBox();
  if(process.env.DRAG==='1'){
    // A continuous stroke out and back across the empty strip below the grid.
    const y=b.y+b.height*.72;
    const x=i=>b.x+b.width*(.78-.04*i);
    await page.mouse.move(x(0),y);
    await page.mouse.down();
    for(let i=1;i<=28;i++){
      await page.mouse.move(x(i<=14?i:28-i),y);
      await page.waitForTimeout(17);
    }
    await page.mouse.up();
    await page.waitForTimeout(1800);
    handoffs.sort((a,b)=>a-b);
    const n=handoffs.length;
    assert.ok(n>2,'No motion events received');
    console.log(n,'events, median worker handoff in ms',
      (handoffs[Math.floor((n-1)/2)]+handoffs[Math.floor(n/2)])/2);
  }else{
    let info;
    for(let i=0;i<cycles;i++){
      if(i)await page.waitForTimeout(4000);
      if(cycles>1)console.log('Cycle',i+1);
      const n=failures.length;
      await page.mouse.click(b.x+.601*b.width,b.y+.416*b.height,{delay:72});
      const opened=await wait('clock');
      await page.waitForTimeout(4000);
      if(dragHome){
        // Use the display's normal pointer path. Time from first contact
        // through presentation, including the duration of the stroke.
        await page.evaluate(()=>{window.dragHome=true;window.swiped=undefined;});
        const x=b.x+.5*b.width;
        await page.mouse.move(x,b.y+.997*b.height);
        await page.mouse.down();
        for(let j=1;j<=12;j++)await page.mouse.move(x,b.y+(.997-.055*j)*b.height);
        await page.mouse.up();
        const stroke=await page.evaluate(()=>{
          window.dragHome=false;
          return performance.now()-window.swiped;
        });
        assert.ok(Number.isFinite(stroke),'Missing edge contact');
        console.log('Bottom-edge pointer stroke in ms',stroke.toFixed(2));
      }else{
        await page.click('[data-key="swipe"]');
      }
      const closed=await wait('home');
      info=await screen.evaluate(c=>({...c.dataset}));
      console.log('Final display and GPU commands',info);
      const sample={clock:opened.seconds,home:closed.seconds};
      if(measure){
        const {movement,geometry}=await page.evaluate(()=>({movement:window.movement,geometry:window.geometry}));
        for(const kind of ['expand','collapse']){
          const {start,end,posted}=kind==='expand'?opened:closed;
          const interval=movement.filter(x=>x.submitted>=start&&x.at<=end);
          const draws=interval.filter(x=>x.kind===kind);
          const frames=realtime?draws.filter((x,j)=>!j||x.hash!==draws[j-1].hash):draws;
          const distinct=new Set(frames.map(x=>x.hash)).size;
          const ms=frames.length?frames.at(-1).at-frames[0].at:0;
          const gap=Math.max(0,...frames.slice(1).map((x,i)=>x.at-frames[i].at));
          const fps=ms>0?(distinct-1)*1000/ms:0;
          const firstMs=frames.length?frames[0].at-start:null;
          const tailMs=frames.length?end-frames.at(-1).at:null;
          console.log(kind,{distinct,ms,fps,maxGapMs:gap,firstMs,tailMs});
          sample[kind]=+fps.toFixed(2);
          if(realtime){
            // Do not accept changes from an unrelated Home or Clock
            // refresh that was in flight at the instant of the input.
            if(kind==='expand'){
              const press=interval.find(x=>x.dimmer>=150&&x.changed-x.dimmer<15);
              sample.iconPressMs=press?+(press.at-start).toFixed(2):null;
            }
            const command=geometry.find(x=>x.kind===kind&&x.posted>=start&&x.posted<=posted);
            const response=command&&draws.find(x=>x.submitted>=command.posted&&x.changed>=20);
            const delay=response?response.at-start:Infinity;
            if(command&&response){
              const phase={
                inputToGeometryMs:command.posted-start,
                geometryToMotionMs:response.at-command.posted,
                inputToSwapMs:posted-start,
                swapToVisibleMs:end-posted
              };
              console.log(kind,'worker and GPU timing',phase);
            }
            sample[kind+'ResponseMs']=+delay.toFixed(2);
            const endpoint=interval.findLast(x=>x.live);
            console.log(kind,'first visible layer change in ms',delay,'live final swap',!!endpoint);
            if(!endpoint)failures.push('Missing live swap during '+kind);
            if(delay>=250)failures.push(kind+' response reached 250 ms');
            if(distinct<2||fps<60)failures.push('Below 60 FPS during '+kind);
            // Averages can conceal a frozen layer. Allow a half-period of
            // scheduling jitter, never a full missed 60 Hz refresh.
            if(gap>25)failures.push('Frame gap over 25 ms during '+kind);
          }else if(distinct<2||fps<15)failures.push('Below 15 FPS during '+kind);
        }
      }
      results.push(sample);
      if(cycles>1){
        for(let j=n;j<failures.length;j++)failures[j]='Cycle '+(i+1)+' '+failures[j];
      }
    }
    if(cycles>1){
      console.table(results);
      const median=key=>{
        const values=results.map(r=>r[key]).sort((a,b)=>a-b);
        const mid=Math.floor(values.length/2);
        return (values[mid]+values[values.length-1-mid])/2;
      };
      console.log('Median seconds for Clock and Home',median('clock'),median('home'));
    }
    const times=await page.evaluate(()=>window.delivery.sort((a,b)=>a-b));
    if(times.length){
      const percentile=p=>times[Math.ceil(p*times.length)-1].toFixed(2);
      console.log(times.length,'SwapEnd frames, worker post through GPU completion in ms, median',
                  percentile(0.5),'p95',percentile(0.95));
    }
    // The timing gate always needs genuine direct swaps and GPU work.
    // Operation coverage is a separate check on the busier checkpoint.
    if(gate||process.env.DIRECT==='1'){
      assert.ok(times.length>=2,'Expected direct frame delivery');
      assert.equal(times.length,await page.evaluate(()=>window.directWrites),'Missing timestamp for a native swap');
      assert.equal(info.backend,'WebGPU');
      assert.ok(+info.swap>0 && +info.surface>0,'Expected a live SwapEnd');
      assert.ok(+info.blends>0,'Expected vImage source-over on WebGPU');
      assert.ok(+info.processedPixels>0);
    }
    if(process.env.DIRECT==='1'){
      assert.ok(+info.expansions>0,'Expected vImage half expansion on WebGPU');
      if(process.env.HALF_SPANS==='1')assert.ok(+info.halfSpans>0,'Expected QuartzCore half-float samples');
      if(process.env.TINT==='1')assert.ok(+info.tints>0,'Expected QuartzCore tint jobs');
      if(process.env.MATRIX==='1')assert.ok(+info.matrices>0,'Expected RenderBox matrix jobs');
      if(process.env.RENDER==='1'){
        for(const key of ['resamples','masks','packs'])assert.ok(+info[key]>0,'Missing GPU '+key);
        const stats=(await page.locator('#log').textContent()).split('\n').filter(l=>l.startsWith('[render] '));
        assert.ok(stats.length,'Missing rendering counters');
        console.log('Last worker sample',stats.at(-1));
      }
    }
  }
  if(process.env.COMPOSITE==='1'){
    const line=(await page.locator('#log').textContent()).split('\n').findLast(s=>s.startsWith('[composite] '));
    const counts=line?.match(/^\[composite\] (\d+) modulated, (\d+) masked pixels in Wasm$/);
    assert.ok(counts&&+counts[1]>0&&+counts[2]>0,'Expected both QuartzCore color operations');
    console.log('Last worker sample',line);
  }
  if(process.env.LUMA==='1'){
    const line=(await page.locator('#log').textContent()).split('\n').findLast(s=>s.startsWith('[luma] '));
    const counts=line?.match(/^\[luma\] (\d+) WebGPU table pixels, (\d+) Wasm table pixels$/);
    assert.ok(counts&&+counts[1]+ +counts[2]>0,'Expected translated luma blends');
    if(process.env.WEBGPU==='1'){
      assert.ok(+counts[1]>0&&+counts[2]===0,'Expected WebGPU table reuse');
      assert.equal(await screen.evaluate(c=>+c.dataset.lumaTables),1);
    }
    console.log('Last worker sample',line);
  }
  if(process.env.MERGES==='1'){
    const line=(await page.locator('#log').textContent()).split('\n').findLast(s=>s.startsWith('[merge] '));
    const counts=line?.match(/^\[merge\] (\d+) WebGPU table pixels, (\d+) Wasm table pixels$/);
    assert.ok(counts&&+counts[1]+ +counts[2]>0,'Expected translated distance-field merges');
    if(process.env.WEBGPU==='1'){
      assert.ok(+counts[1]>0&&+counts[2]===0,'Expected WebGPU table reuse');
      assert.equal(await screen.evaluate(c=>+c.dataset.mergeTables),1);
    }
    console.log('Last worker sample',line);
  }
  if(process.env.CORNERS==='1'){
    const line=(await page.locator('#log').textContent()).split('\n').findLast(s=>s.startsWith('[corners] '));
    const counts=line?.match(/^\[corners\] (\d+) Wasm pixels, (\d+) reused$/);
    assert.ok(counts&&+counts[1]>0,'Expected translated QuartzCore distance and normal spans');
    assert.ok(+counts[2]>0&&+counts[2]<=+counts[1],'Expected cached corner pixels');
    console.log('Last worker sample',line);
  }
  // Capture the same blob as the download, inside this isolated test page.
  // Stop the original machine completely before passing the file to the picker.
  await page.waitForTimeout(3000);
  await page.evaluate(()=>{
    const click=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){
      if(this.download!=='Tabphone.tps')return click.call(this);
      HTMLAnchorElement.prototype.click=click;
      window.gotDownload=true;
    };
    const vm=window.Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...args){
      if(data.type==='checkpoint')this.addEventListener('message',({data:reply})=>{
        if(reply.type==='saved'){window.reply=reply;}
      });
      return vm.call(this,data,...args);
    };
  });
  const began=Date.now();
  await page.click('#snapshot');
  await page.waitForFunction(()=>!!window.reply,undefined,{timeout:150000});
  const result=await page.evaluate(async()=>{
    if(!window.gotDownload||window.reply.error)throw Error(window.reply.error||'No checkpoint');
    const blob=window.reply.blob;
    const bytes=new Uint8Array(await blob.slice(0,4096).arrayBuffer());
    const {hints,config,version}=JSON.parse(new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))));
    const records=new Uint8Array(await blob.slice(blob.size-hints).arrayBuffer());
    const view=new DataView(records.buffer);
    for(let i=9;i<records.length;i+=9){
      const a=view.getBigUint64(i-9,true),b=view.getBigUint64(i,true);
      if(a>b||a===b&&records[i-1]>=records[i+8])throw Error('Non-canonical JIT hint');
    }
    return {version,cores:config.cpus,bytes:blob.size,hints:hints/9};
  });
  console.log('Saved',result,'after ms',Date.now()-began);
  assert.equal(result.cores,4);assert.ok(result.hints>0&&result.hints<=131072);
  await page.click('#stop');
  await page.evaluate(()=>{
    const dt=new DataTransfer();
    dt.items.add(new File([window.reply.blob],'Tabphone.tps'));
    const picker=document.getElementById('picker');
    picker.files=dt.files;
    picker.dispatchEvent(new Event('change'));
    window.reply=null;
    window.framesSeen=[];
    window.guestSample=null;
  });
  await page.click('#start');
  await page.waitForFunction(()=>window.framesSeen.some(f=>f.home),undefined,{timeout:60000});
  console.log('Restored fresh Home surface');
  await page.waitForTimeout(3000);
  const pos=await screen.boundingBox();
  await page.mouse.click(pos.x+.601*pos.width,pos.y+.416*pos.height,{delay:72});
  const reopened=await wait('clock');
  await page.waitForTimeout(4000);
  await page.click('[data-key="swipe"]');
  const returned=await wait('home');
  assert.ok(reopened.end>reopened.start&&returned.end>returned.start&&returned.start>reopened.end);
  assert.equal(await screen.evaluate(c=>c.dataset.backend),'WebGPU');
  console.log('New checkpoint completed Clock and Home');
  assert.deepEqual(requests,[url]);
  assert.deepEqual(stamps(),before);
  assert.deepEqual(failures,[],failures.join(', '));
}finally{
  await browser.close();
}
