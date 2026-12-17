import {check} from './metal-wire.mjs';
import {gpuView} from './metal-view.mjs';

// Each Metal group writes one float4. Keep both stages in GPU order and
// forward only the final range(s) marked dirty by the command encoder.
export function dispatchLuma(c,w,h,x,y){
  const {kernel,cmd,encoder,get,scratch,reserve,sync}=c,{gpu}=cmd;
  const first=kernel.luma===143,lanes=x*y,n=w*h/lanes;
  check(w%x===0&&h%y===0&&c.groupBytes>=16*lanes&&(first||n===1&&y===1),'luma workgroups');
  check(x<=gpu.limits.maxComputeWorkgroupSizeX&&y<=gpu.limits.maxComputeWorkgroupSizeY&&
    lanes<=gpu.limits.maxComputeInvocationsPerWorkgroup,'luma thread count');
  const key=x+'x'+y;
  let pipeline=kernel.formats.get(key);
  if(!pipeline){
    const code='const groupX='+x+'u;const groupY='+y+'u;const lanes='+lanes+'u;'+kernel.code;
    const module=gpu.createShaderModule({label:'Guest QuartzCore luminance',code});
    pipeline=gpu.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}});
    kernel.formats.set(key,pipeline);
  }
  const stage=(slot,size,usage)=>{
    const src=c.buffers[slot];
    check(src&&src[1]%4===0&&size>0,'luma buffer '+slot);
    reserve(size);
    const buffer=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|usage});
    scratch.push(buffer);
    encoder.copyBufferToBuffer(get(src[0],src[1],size),src[1],buffer,0,size);
    return {buffer};
  };
  const params=stage(0,16,GPUBufferUsage.UNIFORM);
  let input;
  if(first){
    const t=c.textures[0];
    check(t?.kind==='texture'&&t.samples===1&&t.slices===1&&!t.volume&&!t.alphaOnly,'luma input');
    sync(t,false);input=gpuView(t);
  }else{
    const src=c.buffers[1],b=src&&cmd.objects.get(src[0]);
    check(b?.kind==='buffer','luma partials');
    const size=Math.floor((b.size-src[1])/16)*16;
    input=stage(1,size,GPUBufferUsage.STORAGE);
  }
  const dest=c.buffers[2],size=16*n;
  check(dest&&dest[1]%4===0,'luma destination');
  const target=get(dest[0],dest[1],size,true);
  reserve(size);
  const buffer=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.STORAGE});
  scratch.push(buffer);
  const group=gpu.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
    {binding:0,resource:params},{binding:1,resource:input},{binding:2,resource:{buffer}}]});
  const pass=encoder.beginComputePass();
  pass.setPipeline(pipeline);pass.setBindGroup(0,group);
  pass.dispatchWorkgroups(w/x,h/y);pass.end();
  encoder.copyBufferToBuffer(buffer,0,target,dest[1],size);
}
