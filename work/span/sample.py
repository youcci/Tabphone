from pathlib import Path
src=Path('app')
out=Path('span/release')
s=(src/'checkpoint.mjs').read_text()
a="  if(hints)parts.push(hot.subarray(0,hints));"
assert s.count(a)==1
(out/'checkpoint.mjs').write_text(s.replace(a,"""  if(hints && hot.length>hints){
    // JIT keys are sorted by guest address. Keep the whole address range
    // represented when a four-core run produces more keys than fit.
    const sample=new Uint8Array(hints);
    for(let i=0;i<hints/9;++i){
      const offset=9*Math.floor(i*(hot.length/9)/(hints/9));
      sample.set(hot.subarray(offset,offset+9),9*i);
    }
    parts.push(sample);
  }else if(hints)parts.push(hot);"""))
s=(src/'tests.mjs').read_text()
a="test('optional capacity check exceeds"
assert s.count(a)==1
(out/'tests.mjs').write_text(s.replace(a,"""test('large multi-core saves sample complete records across the address range',async()=>{
  const files=['Image','rootfs.img','data.img'].map(name=>({name,size:8192,lastModified:12}));
  const keys=131072*2+3,hot=new Uint8Array(keys*9),records=new DataView(hot.buffer);
  for(let i=0;i<keys;i++){
    records.setUint32(i*9,i,true);
    hot[i*9+7]=i>=keys/2?255:0;
    hot[i*9+8]=i&7;
  }
  const vm={
    jitHot:()=>hot,
    snapshotSaveTo(callback){callback(new Uint8Array(64),0);return 64;},
    snapshotRestoreStream(n,load){load(new Uint8Array(n),0);}
  };
  const b=saveVM(vm,new LocalDisks(),files,{cpus:4,epoch:55});
  const bytes=new Uint8Array(await b.arrayBuffer());
  let got;
  restoreVM(vm,new LocalDisks(),files,{size:b.size,slice:(i,j)=>bytes.slice(i,j)},x=>x,data=>{got=data;});
  assert.equal(got.length,131072*9);
  for(const i of [0,1,65535,65536,131071]){
    const k=Math.floor(i*keys/131072);
    assert.deepEqual(got.slice(9*i,9*i+9),hot.slice(9*k,9*k+9));
  }
});
"""+a))
