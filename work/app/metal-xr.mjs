import {check,u32,u64} from './metal-wire.mjs';

// RGB10A8_2P_XR10 ("b3a8"). IOSurface stores one BGR10_XR word and
// one independent alpha byte per pixel. WebGPU blends in RGBA16Float.
export function xrLayout(v,fmt,width,height,offset,pitch,size){
  // The opaque BGR10_XR flavor uses the same codes without plane 1.
  if(fmt===554){
    check(v.byteLength===160&&u32(v,60)===0&&u32(v,120)===0x77333072&&u32(v,124)===0&&
      u32(v,128)===width&&u32(v,132)===height,'BGR10_XR surface facts');
    return {alpha:offset,stride:0,end:offset+(height-1)*pitch+width*4};
  }
  check(v.byteLength===160&&u32(v,60)===0&&u32(v,120)===0x62336138&&u32(v,124)===2&&
    u32(v,128)===width&&u32(v,132)===height,'XR10 surface facts');
  const alpha=u64(v,136),stride=u64(v,144);
  const end=alpha+(height-1)*stride+Math.ceil(width/4)*4;
  check(alpha>=offset+(height-1)*pitch+width*4&&stride>=width&&!(alpha%4||stride%4)&&
    end<=size,'XR10 alpha range');
  return {alpha,stride,end};
}

const program=write=>`
@group(0) @binding(0) var<storage,read_write> data:array<u32>;
@group(0) @binding(1) var image:${write?'texture_2d<f32>':'texture_storage_2d<rgba16float,write>'};
@group(0) @binding(2) var<uniform> layoutXR:vec4u;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let y=id.y;
  let dims=textureDimensions(image);
  if(id.x*4u>=dims.x||y>=dims.y){return;}
  let ai=layoutXR.y+layoutXR.z*y+id.x;
  var alpha=0xffffffffu;
  if(layoutXR.z!=0u){alpha=data[ai];}
  for(var i=0u;i<4u;i++){
    let x=id.x*4u+i;
    if(x>=dims.x){break;}
    let p=vec2i(i32(x),i32(y));
    let j=layoutXR.w+layoutXR.x*y+x;
    let shift=8u*i;
    ${write?`
    let c=textureLoad(image,p,0);
    let rgb=vec3u(round(clamp(c.rgb*510.0+384.0,vec3f(0),vec3f(1023))));
    data[j]=select(0u,0xc0000000u,layoutXR.z==0u)|(rgb.r<<20u)|(rgb.g<<10u)|rgb.b;
    let a=u32(round(saturate(c.a)*255.0));
    alpha=(alpha&~(255u<<shift))|(a<<shift);`:`
    let word=data[j];
    let rgb=vec3u(word>>20u,word>>10u,word)&vec3u(1023u);
    let a=f32((alpha>>shift)&255u)/255.0;
    textureStore(image,p,vec4f((vec3f(rgb)-384.0)/510.0,a));`}
  }
  ${write?'if(layoutXR.z!=0u){data[ai]=alpha;}':''}
}`;

// A whole alpha word belongs to one invocation. Preserve row padding,
// plane gaps and the unused high lanes in the last word of odd-width rows.
export function syncXR(cmd,t,write,get,encoder,scratch,reserve,overwrite=false){
  const {gpu}=cmd,{id,offset,pitch,alpha,stride,end}=t.linear;
  const size=end-offset;
  const buffer=get(id,offset,size,overwrite);
  if(write&&!overwrite)get(id,offset,size,true);
  cmd.xrPipelines??=[];
  const pipeline=cmd.xrPipelines[+write]??=gpu.createComputePipeline({layout:'auto',
    compute:{module:gpu.createShaderModule({code:program(write)}),entryPoint:'main'}});
  const maxStorage=gpu.limits?.maxStorageBufferBindingSize??(128<<20);
  const direct=!!((buffer.usage&GPUBufferUsage.STORAGE)&&buffer.size<=maxStorage);
  let target=buffer;
  if(!direct){
    // Reuse temporary storage within a command buffer, in encoder order.
    if(!scratch.xr||scratch.xr.size<size){
      reserve(size);
      scratch.xr=gpu.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
      scratch.push(scratch.xr);
    }
    target=scratch.xr;
  }
  reserve(16);
  const params=gpu.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});
  scratch.push(params);
  new Uint32Array(params.getMappedRange()).set(direct?
    [pitch/4,alpha/4,stride/4,offset/4]:
    [pitch/4,(alpha-offset)/4,stride/4,0]);
  params.unmap();
  if(!direct)encoder.copyBufferToBuffer(buffer,offset,target,0,size);
  const group=gpu.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
    {binding:0,resource:direct?{buffer:target}:{buffer:target,size}},{binding:1,resource:t.handle.createView()},
    {binding:2,resource:{buffer:params}}]});
  const pass=encoder.beginComputePass();
  pass.setPipeline(pipeline);pass.setBindGroup(0,group);
  pass.dispatchWorkgroups(Math.ceil(t.width/32),Math.ceil(t.height/8));
  pass.end();
  if(write&&!direct)encoder.copyBufferToBuffer(target,0,buffer,offset,size);
}
