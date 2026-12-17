from pathlib import Path
src=Path('app/check-blend.mjs')
s=Path('render/prior/check-blend.mjs').read_text()
s=s.replace('      postMessage({pixels,times,converted:expected.length});','''      // Color and mask spans with both rising and falling ramps,
      // boundaries, half ties and workgroup tails. Compute the reference
      // via weighted sums instead of reproducing the shader.
      let sampled=0,packed=0;
      for(const op of [API.SAMPLE,API.MASK]){
        for(const n of [1,127,129,256,4096]){
          const want=new Uint8Array(n*4);
          const mix=(l,r,t)=>Math.floor(((256-t)*l+t*r+128)/256);
          for(let i=0;i<n;i++){
            const start=i*20,x=i&255,y=(i*41+128)&255;
            for(let j=0;j<16;j++)data[start+j]=(i*29+seed+((op===API.MASK?j&~3:j)*79))&255;
            data.set([x,y,0,0],start+16);
            for(let c=0;c<4;c++){
              const a=start+c;
              want[4*i+c]=mix(mix(data[a],data[a+8],y),mix(data[a+4],data[a+12],y),x);
            }
          }
          if(!run(0,n,op))return postMessage({failed:op,n});
          for(let i=0;i<want.length;i++)if(data[i]!==want[i])
            return postMessage({op,i,actual:data[i],expected:want[i]});
          sampled+=n;
        }
      }
      // Every finite half plus every positive and negative midpoint
      // between adjacent half values (including both sides of zero).
      const f32=new Float32Array(memory.buffer),halves=new Float16Array(memory.buffer);
      const tiny=new Float16Array(2);
      let count=0;
      for(const v of expected)f32[count++]=v;
      for(let word=0;word<0x7bff;word++){
        new Uint16Array(tiny.buffer).set([word,word+1]);
        const tie=(tiny[0]+tiny[1])/2;
        f32[count++]=tie;f32[count++]=-tie;
      }
      const ref=Float16Array.from(f32.subarray(0,count));
      if(!run(0,count/2,API.PACK))return postMessage({failed:API.PACK});
      for(let i=0;i<count;i++)if(!Object.is(halves[i],ref[i]))
        return postMessage({i,actual:halves[i],expected:ref[i]});
      packed=count;
      if(run(0,4097,API.SAMPLE)||run(0,1,77)||run(0,0,API.PACK))
        return postMessage({invalidJobAccepted:true});
      postMessage({pixels,times,converted:expected.length,sampled,packed});''')
s=s.replace("console.log('vImage source-over GPU check'", "console.log('QuartzCore and vImage GPU check'").replace('assert.equal(result.count,18);','assert.equal(result.count,40);')
s=s.replace('assert.equal(test.converted,63488);','assert.equal(test.converted,63488);assert.equal(test.sampled,9218);assert.equal(test.packed,126974);')
src.write_text(s)
