from pathlib import Path
f=Path('app/tests.mjs')
s=f.read_text()
a=s.index("test('optional capacity")
s=s[:a]+'''test('restore reuses bounded translation hints and rejects invalid sizes',async()=>{
  const files=['Image','rootfs.img','data.img'].map(name=>({name,size:8192,lastModified:12}));
  const disks=new LocalDisks(), config={cpus:4,epoch:55};
  const hints=Uint8Array.from({length:18},(_,i)=>i);
  const vm={
    jitHot:()=>hints,
    snapshotSaveTo(callback){callback(new Uint8Array(64),0);return 64;},
    snapshotRestoreStream(n,load){load(new Uint8Array(n),0);}
  };
  const b=saveVM(vm,disks,files,config);
  const bytes=new Uint8Array(await b.arrayBuffer());
  const file={size:b.size,slice:(i,j)=>bytes.slice(i,j)};
  let received=null;
  assert.deepEqual(restoreVM(vm,disks,files,file,x=>x,data=>{received=data;}),config);
  assert.deepEqual(received,hints);
  const header=JSON.parse(new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))));
  for(const length of [1,-9,131073*9]){
    bytes.fill(0,0,4096);
    bytes.set(new TextEncoder().encode(JSON.stringify({...header,hints:length})));
    file.size=b.size-hints.length+length;
    assert.throws(()=>restoreVM(vm,disks,files,file,x=>x),/Invalid/);
  }
  delete header.hints;
  bytes.fill(0,0,4096);
  bytes.set(new TextEncoder().encode(JSON.stringify(header)));
  file.size=b.size-hints.length;
  assert.deepEqual(restoreVM(vm,disks,files,file,x=>x,()=>assert.fail()),config);
});
'''+s[a:]
f.write_text(s)
f=Path('build.sh')
f.write_text(f.read_text().replace('vetro-cpu -p vetro-platform --lib','vetro-cpu -p vetro-platform -p vetro-jit --lib'))
