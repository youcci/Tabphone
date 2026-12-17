from pathlib import Path
p=Path('app/check-fixed.mjs')
s=p.read_text()
s=s.replace("['sampled',1,1,1,2]", "['sampled',1,1,1,2],['wakeEdge',1,0,0,3]")
s=s.replace("      const desc=new", """      if(mode===3){
        // The wake specialization draws a smooth shape from interpolated
        // coordinates. Its uniform vector starts at a nonzero guest offset.
        for(const [i,x,y] of [[0,-1,-1],[1,3,-1],[2,-1,3]])contents.set([x,y],i*12+4);
        contents.set([1.3,1.3,0,0],80);
        contents.set([1,1,0,0],144);
        gpu.queue.writeBuffer(raw,0,contents);
      }
      const desc=new""")
s=s.replace('      const constant=(offset,i)=>{','''      if(mode===3)Object.assign(args,{5:2,28:3,32:1,47:11});
      const constant=(offset,i)=>{''')
s=s.replace('      if(mode===2){','''      if(mode===3){
        if(pipe.fixedBytes!==16||pipe.sampled||pipe.lodBias)throw Error('wrong shape resources');
        render.fragment.set(1,[3,576]);
      }
      if(mode===2){''')
s=s.replace('size:256,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ','size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ').replace('{buffer:read},[1,1]','{buffer:read,bytesPerRow:256},size')
s=s.replace('''        const pixel=new Uint32Array(read.getMappedRange())[0];
        read.unmap();
        if(pixel!==''','''        const pixels=new Uint32Array(read.getMappedRange()),pixel=pixels[0];
        if(mode===3){
          const center=pixels[16*64+16],edge=pixels.subarray(16*64,16*64+32);
          if(pixel!==0||center!==0xffffffff||!edge.some(p=>(p>>>24)>0&&(p>>>24)<255))
            results[key]='edge '+[pixel,center,...edge].map(p=>p.toString(16)).join(' ');
        }else if(pixel!==''')
s=s.replace("results[key]='wrong color '+pixel.toString(16);","results[key]='wrong color '+pixel.toString(16);\n        read.unmap();").replace('.length,6);','.length,7);')
p.write_text(s)
