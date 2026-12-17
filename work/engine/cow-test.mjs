test('TAB3 keeps equal pages private on write and checks references and collisions',async()=>{
  const files=['Image','rootfs.img','data.img'].map(name=>({name,size:65536,lastModified:12}));
  const disks=new LocalDisks(), config={cpus:4,epoch:55};
  const vm={
    jitHot:()=>new Uint8Array(9).fill(42),
    snapshotSaveTo(callback){callback(new Uint8Array(64),0);return 64;},
    snapshotRestoreStream(n,load){load(new Uint8Array(n),0);}
  };
  for(const id of [0,2]){
    for(const i of [0,1,7,10])disks.transfer(id,4096*i,new Uint8Array(4096).fill(7+id),true);
    // Last byte is outside the sampled hash.
    disks.transfer(id,4096*11-1,new Uint8Array([19]),true);
  }
  const b=saveVM(vm,disks,files,config);
  const bytes=new Uint8Array(await b.arrayBuffer());
  const header=JSON.parse(new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))));
  assert.equal(header.version,'TAB3');
  assert.deepEqual(header.counts,[2,2]);
  assert.deepEqual(header.copies,[2,2]);
  const restore=()=>{
    const dest=new LocalDisks();
    const file={size:b.size,slice:(i,j)=>bytes.subarray(i,j)};
    assert.deepEqual(readConfig(file,x=>x),config);
    restoreVM(vm,dest,files,file,x=>x,h=>assert.deepEqual(h,vm.jitHot()));
    return dest;
  };
  const dest=restore();
  assert.deepEqual(dest.layers,disks.layers);
  for(const id of [0,2]){
    const layer=dest.layers[id];
    assert.equal(layer.get(0),layer.get(1));
    dest.transfer(id,0,new Uint8Array(4096).fill(3),true);
    dest.transfer(id,4097,new Uint8Array([8]),true);
    assert.equal(layer.get(0)[1],3);
    assert.equal(layer.get(1)[0],7+id);
    assert.equal(layer.get(1)[1],8);
    assert.equal(layer.get(7)[1],7+id);
    assert.equal(layer.get(10).at(-1),19);
  }
  const view=new DataView(bytes.buffer);
  const at=4096+64+2*4100;
  for(const [index,prior] of [[1,6],[1,1],[0,0],[3*2**18,0]]){
    view.setUint32(at,index,true);
    view.setUint32(at+4,prior,true);
    assert.throws(restore,/Invalid/);
  }
});
