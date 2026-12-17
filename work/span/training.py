exec(open('span/merge.py').read())
sub('            for worker in &mut others {','''            self.keep_hot(j);
            {
                let mut out = TRAINING.lock().unwrap();
                out.clear();
                for &(pc,fl) in &self.hot_carry {
                    out.extend_from_slice(&pc.to_le_bytes());
                    out.push(fl);
                }
            }
            for worker in &mut others {''')
p.write_text(s+'''
static TRAINING: std::sync::Mutex<Vec<u8>> = std::sync::Mutex::new(Vec::new());
#[unsafe(no_mangle)]
pub extern "C" fn vetro_training() -> u64 {
    let v=TRAINING.lock().unwrap();
    ((v.as_ptr() as u64)<<32) | v.len() as u64
}
''')
p=base/'app/worker.mjs'
s=p.read_text()
sub('self.onmessage=({data})=>{','''self.onmessage=({data})=>{
  if(data.type==='learn'){
    changes=changes.then(async()=>{
      paused=true;
      transitioning=true;
      await machine.stopParallel();
      const v=swaps.vetro_training();
      const main=new Uint8Array(swaps.memory.buffer,Number(v>>32n),Number(v&0xffffffffn)).slice();
      const hot=machine.jitHot();
      send({type:'training',main:main.toBase64(),full:hot.toBase64()});
    }).catch(finish);return;
  }''')
p.write_text(s)
s=Path('hinge/screen.mjs').read_text()
sub('        super(...args);',"""        super(...args);
        window.phone=this;
        this.addEventListener('message',({data})=>{if(data.type==='training')window.learned=data});""")
sub('  assert.deepEqual(requests,[url]);',"""  await page.waitForTimeout(3000);
  await page.evaluate(()=>window.phone.postMessage({type:'learn'}));
  await page.waitForFunction(()=>window.learned);
  const {full,main}=await page.evaluate(()=>window.learned);
  for (const [label,encoded] of Object.entries({full,main})){
    const bytes=Buffer.from(encoded,'base64');
    console.log(label,bytes.length/9);
    fs.writeFileSync('span/'+label+'.private',bytes,{mode:0o600});
  }
  assert.deepEqual(requests,[url]);""")
Path('span/collect.mjs').write_text(s)
