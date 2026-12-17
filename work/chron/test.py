from pathlib import Path
src=Path('app/check-atomics.mjs')
s=Path('chron/original-atomics.mjs').read_text().replace('wasm,core','wasm,core,conflict',1)
s=s.replace('const words=new Uint32Array([','''// Each pair of addresses differs by 4 MiB and shares one cache
    // slot. Evict from just the read table, just the write table,
    // then both. Finish with an exclusive update through the second way.
    const words=new Uint32Array(conflict?[
      0xd2a80203, // movz x3,#0x4010,lsl #16
      0xd2a80a05, // movz x5,#0x4050,lsl #16
      0xd2800021, // movz x1,#1
      0xd2a00044, // movz x4,#2,lsl #16
      0x91400466, // add x6,x3,#4096
      0x914004a7, // add x7,x5,#4096
      0x91400868, // add x8,x3,#8192
      0x914008a9, // add x9,x5,#8192
      0x91400c6a, // add x10,x3,#12288
      0x91400cab, // add x11,x5,#12288
      0xf8210062, // ldadd x1,x2,[x3]
      0xf94000ac, // ldr x12,[x5]
      0xf82100c2, // ldadd x1,x2,[x6]
      0xf90000e1, // str x1,[x7]
      0xf8210102, // ldadd x1,x2,[x8]
      0xf8210122, // ldadd x1,x2,[x9]
      0xc85f7d4d, // ldxr x13,[x10]
      0x910005ad, // add x13,x13,#1
      0xc8027d4d, // stxr w2,x13,[x10]
      0xf9000161, // str x1,[x11]
      0xf1000484, // subs x4,x4,#1
      0x54fffea1, // b.ne #-44
      0x14000000  // b .
    ]:[''')
s=s.replace('m.run(2_000_000)','m.run(conflict?4_000_000:2_000_000)').replace('''    const bytes=m.readPhys(0x40100000n,8);
    postMessage({result,elapsed,steps,value:Number(new DataView(bytes.buffer).getBigUint64(0,true)),jit:stats?.jitSteps});''','''    const values=[];
    for(const base of [0x40100000n,0x40500000n]){
      for(let j=0n;j<4n;j++){
        const bytes=m.readPhys(base+j*4096n,8);
        values.push(Number(new DataView(bytes.buffer,bytes.byteOffset).getBigUint64(0,true)));
      }
    }
    postMessage({result,elapsed,steps,values,jit:stats?.jitSteps,loads:stats?.hostLds,stores:stats?.hostSts});''')
a=s.index('    const data=await page.evaluate')
b=s.index('    await page.close();',a)
part=s[a:s.index("    console.log('Threaded LDADD",a)].replace('page.evaluate(source=>','page.evaluate(({source,conflict})=>').replace("core:read('core')","conflict,core:read('core')").replace('}),code.text+', '}),{conflict,source:code.text+').replace('check.toString());','check.toString()});')
part+='''    console.log(conflict?'Threaded conflicting atomics':'Threaded LDADD test',data);
    assert.equal(data.error,undefined);
    assert.equal(data.result,'Budget');
    const n=131072;
    assert.deepEqual(data.values,conflict?[n,n,n,n,0,1,n,1]:[2*n,0,0,0,0,0,0,0]);
    const budget=conflict?2_000_000:1_000_000;
    assert.ok(data.steps>=budget&&data.steps<budget+1000,'Parked core counted as work');
    if(!process.env.BASELINE){
      assert.ok(data.jit>budget*.95,'Atomic loop fell back to the interpreter');
      assert.ok(data.loads+data.stores<100,'Cached atomic loop kept calling the host');
    }
'''
s=s[:a]+"    for(const conflict of [false,true]){\n"+''.join('  '+l+'\n'for l in part.splitlines())+'    }\n'+s[b:]
src.write_text(s)
