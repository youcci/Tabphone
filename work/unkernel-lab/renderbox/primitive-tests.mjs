// SPDX-License-Identifier: AGPL-3.0-only
// Exercise the guest descriptor, bindings and pass splitting on hardware.
import {Render} from '../../app/metal-render.mjs';
import {texture,sampler} from '../../app/metal-pipeline.mjs';

export async function primitiveTests(cmd,pipes,words){
  const {gpu,objects}=cmd;
  const results=[];
  for(const [mode,pipe,format] of [
    ['primitive-bgra',pipes.image8,80],['primitive-packed',pipes.image10,90],
    ['primitive-float',pipes.image16,115],['primitive-alpha',pipes.alphaOnly,10],
    ['clipped-tinted-alpha',pipes.tintedAlpha,10],
    ['inset',pipes.image16,115],['unnormalized',pipes.image16,115],
    ['red-mask',pipes.imageDepth,80],['modulated-mask',pipes.imageModulate,80],
    ['depth-reject',pipes.imageDepth,80],['solid',pipes.solid,550],
    ['linear-ramp',pipes.linear,115],['cubic-ramp',pipes.cubic,115],
    ['cubic-bgra',pipes.cubic8,80],['mix',pipes.mix,550],
    ['mixed-ramp',pipes.mixedCubic,115],['clamped',pipes.clamped,550],
    ['alpha-window',pipes.alpha,80],['alpha-edge',pipes.alpha,80],
    ['highlight',pipes.highlight,115],['highlight-border',pipes.highlight,115],
    ['multiply-image',pipes.multiplyImage,115],['multiply-tint',pipes.tint,115],
    ['mixed-ramp8',pipes.mixed8,80],['ramp-depth',pipes.rampDepth,115],
    ['masked-matrix',pipes.maskedMatrix,115],['threshold',pipes.threshold,550],
    ['edge-depth',pipes.edgeDepth,550],['edge-image',pipes.edgeImage,80],
    ['spill-add',pipes.spillAdd,115],['spill-mask',pipes.spillMask,80],['masked-image',pipes.maskedImage,115],
    ['spill-offset',pipes.spillOffset,115],
    ['spill-over',pipes.spillOver,115],
    ['tint-depth',pipes.tintDepth,115],
    ['image-direct',pipes.direct,80],['layer-converted',pipes.converted,80],
    ['layer-direct',pipes.toLayer,80],['rounded-mask',pipes.rounded,115],
    ['ramp-modulated',pipes.rampModulate,115],
    ['masked-multiply',pipes.maskedMultiply,115],['masked-tint',pipes.maskedTint,115],
    ['image-minimum',pipes.minimum,115],
    ['color-transfer',pipes.colorTransfer,115],['transparent-transfer',pipes.colorTransfer,115],
    ['layer-transfer',pipes.layerTransfer,115],
    ['flat-converted',pipes.flatConverted,80],['flat-image',pipes.flatImage,80],
    ['inverse-mask',pipes.inverse,115],['clipped-mask',pipes.clipped,115],
    ['converted-image',pipes.convertedImage,80],['layer-stretch',pipes.layerStretch,80],
    ['angular-stroke',pipes.angular,115],['layer-linear',pipes.layerLinear,115],
    ['alpha-ramp',pipes.alphaRamp,115],['layer-stretch-float',pipes.stretchFloat,115],
    ['bicubic-float',pipes.image16,115],['bicubic-unorm',pipes.image16,115]
  ]){
    const stretch=pipe===pipes.layerStretch||pipe===pipes.stretchFloat;
    const alphaRamp=pipe===pipes.alphaRamp;
    const mask=pipe.rb===173,image=pipe.rb===171||mask||stretch,solid=pipe.rb===174;
    const angular=pipe===pipes.angular;
    const cubic=pipe.rb===176&&pipe!==pipes.linear&&pipe!==pipes.layerLinear||pipe.rb===184;
    const clamped=pipe===pipes.clamped,alpha=pipe===pipes.alpha,highlight=pipe===pipes.highlight;
    const multiply=pipe===pipes.multiplyImage||pipe===pipes.maskedMultiply,mixed=pipe===pipes.mixedCubic||pipe===pipes.mixed8;
    const tint=pipe===pipes.tint||pipe===pipes.maskedTint,threshold=pipe===pipes.threshold,matrix=pipe===pipes.maskedMatrix;
    const weight=pipe===pipes.maskedMultiply||pipe===pipes.maskedTint?0.25:0.5;
    const bicubic=mode.startsWith('bicubic'),unorm=mode==='bicubic-unorm';
    const spill=pipe.rb===185,layerColor=[0.75,0.125,0.625,1];
    const toLayer=pipe.slot===2,rounded=pipe.rb===186,inverse=pipe===pipes.inverse;
    const converted=[pipes.converted,pipes.flatConverted,pipes.convertedImage].includes(pipe);
    const transfer=pipe===pipes.colorTransfer||pipe===pipes.layerTransfer;
    const background=[0.25,0.5,0.75,1];
    const inset=mode==='inset',pixel=mode==='unnormalized',occluded=mode==='depth-reject';
    gpu.pushErrorScope('validation');
    const scratch=[],encoder=gpu.createCommandEncoder();
    cmd.allocated=0;cmd.capacity=262144;
    const tex=(id,fmt)=>{
      const v=new DataView(new ArrayBuffer(104));
      words(v,56,[fmt,2,32,32,1,1,1,1]);
      texture(cmd,id,v,519);
      const t=objects.get(id);
      scratch.push(t.handle);return t;
    };
    const color=tex(100,format),coverage=tex(101,105);
    tex(102,260);
    const pass=new DataView(new ArrayBuffer(152+88*3));
    words(pass,0,[3]);words(pass,24,[102]);words(pass,48,[2,0]);
    words(pass,88,[102]);words(pass,104,[2,0]);pass.setFloat64(40,occluded?0.125:1,true);
    words(pass,152,[100]);words(pass,200,[2,1]);
    if(mode==='mix')pass.setFloat64(168,0.5,true);
    if(multiply||mixed||tint||spill)background.forEach((value,i)=>pass.setFloat64(168+8*i,value,true));
    if(matrix)[0.25,0.125,0.375,0.5].forEach((value,i)=>pass.setFloat64(168+8*i,value,true));
    if(transfer)[0.375,0.125,0.25,mode==='transparent-transfer'?0:0.5].forEach((value,i)=>pass.setFloat64((toLayer?344:168)+8*i,value,true));
    if(pipe===pipes.minimum)[0.125,0.09375,0.25,0.1875].forEach((value,i)=>pass.setFloat64(168+8*i,value,true));
    if(threshold)pass.setFloat64(192,0.5,true);
    if(mode==='alpha-window')pass.setFloat64(192,0.5,true);
    words(pass,240,[101]);words(pass,288,[2,1]);
    pass.setFloat64(256,0.5,true);pass.setFloat64(264,0.125,true);
    const layer=(spill||toLayer)&&tex(107,format);
    if(layer){
      words(pass,328,[107]);words(pass,376,[2,1]);
      if(spill)layerColor.forEach((value,i)=>pass.setFloat64(344+8*i,value,true));
      if(alphaRamp)pass.setFloat64(368,0.75,true);
    }
    const render=new Render(pass,cmd,(id,at,n)=>{
      const b=objects.get(id);
      if(at<0||at+n>b.size)throw Error('primitive binding range');
      return b.handle;
    },encoder,scratch,()=>{},()=>{});
    const buffer=(id,array,offset=0)=>{
      const size=array.byteLength+offset;
      const handle=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|
        GPUBufferUsage.STORAGE|GPUBufferUsage.INDEX});
      scratch.push(handle);gpu.queue.writeBuffer(handle,offset,array);
      objects.set(id,{kind:'buffer',handle,size});return handle;
    };
    const u=new Float32Array(61);
    const h=new Float16Array(u.buffer);
    u.set([2,0,0,2,-1,-1,0.328125,0.875]);
    u.fill(0.125,12,16);u.set([1,2**30],16);
    h[40]=0.5;
    const scale=pixel?16:0.5;
    u.set([scale,0,0,-scale,scale,scale],21);
    u.set([8.5,8.5,23.5,23.5].map(x=>pixel?x:x/32),29);
    if(bicubic){
      u[25]+=0.25/32;u[26]+=0.5/32;
      u.set([0,0,1,1],29);
    }
    const stops=[[0.25,0.5,0.75,1],[0.75,0.25,0.5,1]];
    if(solid)h.set([0.75,0.5,0.25,1],42);
    if(clamped||alpha||stretch||alphaRamp){
      u[6]=2**30;
      u.set([0.5,0,0,-0.5,0.5,0.5],7);
    }
    if(clamped){
      h[26]=0.5;
      u.set([8.5/32,4.5/32,15/32,23/32,1,0,0,1,0,0,0,8.5/32,1,23.5/32],14);
    }
    if(alpha){
      u.set([1,0],17);
      h.set([0.75,0.25,0.5,1],38);
    }
    if(alphaRamp){
      u.set([1,0],17);h[46]=2;
      const table=new Float16Array([0,0,1,0, 0.25,0.75,0.5,1, 0.5,0,0,0.5]);
      buffer(111,table,12);render.fragment.set(3,[111,12]);
    }
    if(threshold||matrix){
      u[6]=2**30;
      if(threshold)u.set([0,0,0,0,0,0],7);
      if(matrix)h.set([0,1,0,0,0,0,1,0,1,0,0,0,0,0,0,0,0.125,0,0,0],14);
    }
    if(highlight){
      u.set([16,0,0,-16,16,mode==='highlight-border'?8:16],21);
      h[54]=0.5;
      u.set([1,0,0,0,0,1,0],28);
      h.set([1,1,1,0.5],70);
      u.set([1,0.5],37);
    }
    if(multiply||converted||transfer){
      if(transfer){
        u[6]=2**30;
        h.set([0,1,0,0,0,1,1,0,0,0,0.875,-0.1875,0,0,1,0,1,0,-1,0,0],14);
      }
      h.set([0.5,1,0.5,1],54);
      h.set([0,1,0,0,0,1,-1,0,0],87);
      if(toLayer)h.set([0,0,1,1,0,0,0,1,0],87);
      const values=new Float16Array(8192);
      const bits=new Uint16Array(values.buffer);
      for(let j=0;j<4096;j++){
        bits[j]=j*8;values[4096+j]=0.5*values[j];
      }
      buffer(112,values,260);render.fragment.set(5,[112,260]);
    }
    if(tint)h.set([0.5,1,0.5,1],54);
    if(pipe===pipes.tintDepth||pipe===pipes.tintedAlpha)h.set([0.25,0.75,0,0.5],54);
    if(spill){u[6]=2**30;h[14]=0.5;}
    if(rounded||angular){
      u.set([0.1875,0.25,0.125],6);
      h.set([-4,0.5],38);
      h[42]=0.5;
      if(angular){
        u[18]=1.75/32;
        u[25]=u[26]=u[27]=u[28]=0;
      }
    }
    if(!solid&&!alpha&&!matrix&&!threshold&&!spill&&!rounded&&!transfer){
      const src=tex(103,unorm?70:115);
      render.textures.set(image||clamped||highlight?0:3,src);
      const field=new Float16Array(32*32*4);
      for(let i=0;i<1024;i++)field.set(highlight?[0,i%32<16?0:0.5,0.5,1]:
        multiply&&i%32===0?[0,0,0,0]:image||clamped?[i%32/64,(i>>5)/64,0.25,0.5]:[0.5,0.5,0.5,1],4*i);
      if(pipe===pipes.tintedAlpha)for(let i=0;i<1024;i++)field[4*i+3]=((i%32)+(i>>5))/64;
      if(bicubic)for(let i=0;i<1024;i++){
        const x=Number(i%32>=16),y=Number((i>>5)>=16);
        field.set([x,y,x*y,1],4*i);
      }
      if(toLayer&&image&&!stretch)for(let i=0;i<1024;i+=32)field.set([1,0,0,0],(i+12)*4);
      gpu.queue.writeTexture({texture:src.handle},unorm?Uint8Array.from(field,n=>n*255):field,{bytesPerRow:unorm?128:256},[32,32]);
      if(image){
        const s=new DataView(new ArrayBuffer(80));
        words(s,56,[1,0,0,pixel?0:3]);
        if(bicubic)words(s,24,[2,2]);
        sampler(cmd,110,s,0);render.samplers.set(0,objects.get(110));
      }else if(cubic){
        h[68]=2;
        const table=new Float16Array(32);
        for(let i=0;i<2;i++)table.set([i*0.25,0.25,0.5,1,0.25,0,0,0,0,0.25,0,0,0,0,0.25,0],16*i);
        const offset=format===80?260:24;
        buffer(111,table,offset);render.fragment.set(3,[111,offset]);
      }else if(!highlight&&!clamped)h.set(stops.flat(),60);
    }
    const vertex=u.slice();new Float16Array(vertex.buffer)[40]=0.25;
    buffer(104,vertex);buffer(105,u);render.vertex.set(0,[104,0]);render.fragment.set(0,[105,0]);
    render.pipeline=pipe;
    render.ds={read:[255,255],write:[255,255],depthWriteEnabled:true,depthCompare:'less'};
    const indices=buffer(106,new Uint16Array([0,1,2,2,3,0].map(x=>inset?x+4:x)));
    if(spill){
      // The overlapping area must see the cleared layer, while the
      // untouched region still sees the initial load action.
      render.ds.depthWriteEnabled=false;
      render.scissor=[2,4,13,22];
      render.draw(0,6,1,0,{buffer:indices,size:12,offset:0,base:0,format:'uint16'});
      render.scissor=undefined;
    }
    render.draw(0,6,1,0,{buffer:indices,size:12,offset:0,base:0,format:'uint16'});
    render.end();
    const read=gpu.createBuffer({size:layer?24576:16384,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    for(const [i,t] of (layer?[color,coverage,layer]:[color,coverage]).entries())
      encoder.copyTextureToBuffer({texture:t.handle},{buffer:read,bytesPerRow:256,offset:i*8192},[32,32]);
    gpu.queue.submit([encoder.finish()]);
    const error=await gpu.popErrorScope();
    if(error)throw Error(mode+' '+error.message.slice(0,512));
    await read.mapAsync(GPUMapMode.READ);
    const bytes=read.getMappedRange(),rg=new Float32Array(bytes,8192);
    const half=new Float16Array(bytes),packed=new Uint32Array(bytes),raw=new Uint8Array(bytes);
    let maxError=0;
    for(let i=0;i<1024;i++){
      const x=i%32,y=i>>5,u=(x+0.5)/32;
      const inside=!inset||x>=4&&x<28&&y>=4&&y<28;
      const clamp=z=>Math.max(8,Math.min(23,z));
      const aa=Math.min(1,Math.max(0,11-Math.abs(x-15.5)));
      let expected;
      if(bicubic){
        // Step response at a quarter texel horizontally and half a
        // texel vertically. The float texture keeps negative lobes.
        const r=x<14?0:x>16?1:[-3/128,26/128,137/128][x-14];
        const g=y<14?0:y>16?1:[-1/16,0.5,17/16][y-14];
        expected=[r,g,r*g,1].map(n=>0.5*(unorm?Math.max(0,Math.min(1,n)):n));
      }else if(mask||highlight||pipe.rb===184||rounded||!inside)expected=[0,0,0,0];
      else if(toLayer&&image){
        if(raw.subarray(y*256+4*x,y*256+4*x+4).some(Boolean))throw Error(mode+' primary changed');
        const src=converted?[y/256,0.0625,x/256,0.25]:[x/128,y/128,0.125,0.25];
        const edge=pipe===pipes.converted||pipe===pipes.toLayer;
        expected=src.map(n=>stretch?n*2:x===12?0:edge?n*aa:n);
      }
      else if(pipe===pipes.direct)expected=[x/128,y/128,0.125,0.25];
      else if(alphaRamp)expected=[0.375,0.375,0.25,0.75];
      else if(pipe===pipes.clipped)expected=[clamp(x)/256,clamp(y)/256,0.0625,0.125];
      else if(pipe===pipes.tintedAlpha)expected=[0,0,0,(clamp(x)+clamp(y))/256];
      else if(pipe===pipes.minimum)expected=[Math.min(16,clamp(x))/128,Math.min(12,clamp(y))/128,0.125,0.1875];
      else if(matrix)expected=[0.40625,0.21875,0.34375,0.625];
      else if(transfer)expected=mode==='transparent-transfer'?[0,0,0,0]:[-0.09375,0.0625,0.125,0.5];
      else if(threshold)expected=[0.5,0.5,0.5,0.5];
      else if(tint)expected=background.map((b,k)=>b*(1+weight*([x/128,y/64,0.125,0.5][k]-0.5)));
      else if(pipe===pipes.edgeImage)expected=[x/128,y/128,0.125,0.25].map(n=>n*aa);
      else if(pipe===pipes.maskedImage)expected=[x/256,y/256,0.0625,0.125];
      else if(spill){
        const start=16384+256*y+x*layer.bpp;
        if(raw.subarray(start,start+layer.bpp).some(Boolean))throw Error(mode+' residual layer '+i);
        const offset=pipe===pipes.spillOffset?0.5:0;
        expected=background.map((n,k)=>pipe===pipes.spillOver?(n+layerColor[k])*0.5:
          format===115?(k===3?1:n+layerColor[k]*0.5-offset):n*0.75+layerColor[k]*0.25);
      }
      else if(alpha)expected=[0.75,0.25,0.5,1].map(n=>n*(mode==='alpha-window'?1:0.5));
      else if(multiply){
        const src=[-0.0625,x/128,y/256,0.5];
        expected=background.map((b,k)=>x===0?b:b*(1+weight*(src[k]-0.5)));
      }else if(image||clamped)expected=[clamp(x)/128,clamp(y)/128,0.125,0.25];
      else if(mode==='mix')expected=[0.5625,0.125,0.0625,0.25];
      else if(solid)expected=[0.75,0.5,0.25,1].map(n=>n*0.25*aa);
      else if(cubic){
        const coord=angular?(Math.atan2(y-15.5,x-15.5)/(2*Math.PI)+1)%1:u;
        const t=coord*2%1,amount=angular?cornerCoverage(x,y,false,true):0.25*aa;
        expected=[0.25*(Math.floor(coord*2)+t),0.25*(1+t*t),0.5+0.25*t**3,1]
          .map((n,k)=>mixed?n*0.25+background[k]*0.75:n*amount);
      }else expected=stops[0].map((n,j)=>0.5*(n+(stops[1][j]-n)*u));
      const r=pipe===pipes.rampModulate?0.25:rounded?cornerCoverage(x,y,inverse):pipe===pipes.tintDepth?0.125*aa:pipe===pipes.edgeDepth?0.25*aa:highlight?(x<16||mode==='highlight-border'&&y<8?0.125*aa:0):
        mask&&!occluded?(pipe===pipes.imageModulate?0.125:0.25):0.5;
      const maskError=Math.abs(rg[2*i]-r);
      if(!(maskError<=(rounded?0.0005:0))||rg[2*i+1]!==0.125)throw Error(mode+' mask '+i+' '+[rg[2*i],rg[2*i+1]]+' vs '+r);
      maxError=Math.max(maxError,maskError);
      let actual,levels;
      if(format===80){
        const off=(toLayer?16384:0)+256*y+4*x;
        actual=[raw[off+2],raw[off+1],raw[off],raw[off+3]];
        levels=[255,255,255,255];
      }else if(format===90){
        const v=packed[64*y+x];
        actual=[v&1023,(v>>>10)&1023,(v>>>20)&1023,v>>>30];
        levels=[1023,1023,1023,3];
      }else if(format===10){
        actual=[raw[256*y+x]];expected=[expected[3]];levels=[255];
      }else{
        if(toLayer&&half.subarray(4*i,4*i+4).some(Boolean))throw Error(mode+' primary changed');
        const start=(toLayer?8192:0)+4*i;
        actual=Array.from(half.subarray(start,start+4));
      }
      for(let k=0;k<actual.length;k++){
        const err=levels?Math.abs(actual[k]-Math.round(levels[k]*expected[k]))/levels[k]:
          Math.abs(actual[k]-Math.f16round(expected[k]));
        if(!(err<=(levels?1/levels[k]:0.0005)))throw Error(mode+' pixel '+i+' '+actual+' expected '+expected);
        maxError=Math.max(maxError,err);
      }
    }
    results.push({mode,compared:1024,maxError});
    read.unmap();read.destroy();
    for(const h of scratch)h.destroy();
  }
  return results;
}

// Compute distance in pixels and use the neighboring fragment lanes
// for the 2 × 2 derivative. The uniform radii are 6, 8 and 4 pixels.
function cornerCoverage(x,y,inverse,stroke=false){
  const distance=(i,j)=>{
    const dx=Math.abs(i-15.5)-6,dy=Math.abs(j-15.5)-8;
    const a=Math.max(0,dx),b=Math.max(0,dy),d=Math.hypot(a,b);
    const k=Math.min(a,b)/(0.361*Math.min(a,b)+0.639*(Math.max(a,b)+Math.max(4-d,0)/4));
    const edge=Math.min(0,Math.max(dx,dy))+d-4+4*k**3*(-0.89735+1.346025*k-0.53841*k*k);
    return stroke?Math.abs(edge)-1.75:edge;
  };
  const d=distance(x,y),w=Math.abs(d-distance(x^1,y))+Math.abs(d-distance(x,y^1));
  if(inverse)return 1-Math.max(0,Math.min(1,0.5-d/8))/4;
  const t=Math.max(0,Math.min(1,0.5-d/w));
  return t*t*(3-2*t)/4;
}
