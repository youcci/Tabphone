import {check,u32,u64} from './metal-wire.mjs';

// RGB10A8_2P_XR10 ("b3a8"), BGR10_XR ("w30r") and BGRA10_XR ("w40a"/"w40m").
// WebGPU blends in RGBA16Float and converts linear buffers via compute passes.
export function xrLayout(v,fmt,width,height,offset,pitch,size){
  // BGRA10_XR (552) / BGRA10_XR_sRGB (553): 64-bit little-endian (B10,G10,R10,A10
  // in MSBs 6..15 of each u16 lane, extended range (u - 384) / 510).
  if(fmt===552||fmt===553){
    if(v.byteLength===160){
      const fourcc=u32(v,120);
      check(u32(v,60)===0&&(fourcc===0x77343061||fourcc===0x7734306d)&&u32(v,124)===0&&
        u32(v,128)===width&&u32(v,132)===height,'BGRA10_XR surface facts');
    }
    return {alpha:offset,stride:0,end:offset+(height-1)*pitch+width*8};
  }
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

const program64=(write,srgb)=>`
@group(0) @binding(0) var<storage,read_write> data:array<u32>;
@group(0) @binding(1) var image:${write?'texture_2d<f32>':'texture_storage_2d<rgba16float,write>'};
@group(0) @binding(2) var<uniform> layoutXR:vec4u;
${srgb?(write?`
fn toSrgb(v:vec3f)->vec3f{
  let a=abs(v);
  let s=select(a*12.92,pow(a,vec3f(1.0/2.4))*1.055-vec3f(0.055),a>vec3f(0.0031308));
  return sign(v)*s;
}`:`
fn fromSrgb(v:vec3f)->vec3f{
  let a=abs(v);
  let l=select(a/12.92,pow((a+vec3f(0.055))/1.055,vec3f(2.4)),a>vec3f(0.04045));
  return sign(v)*l;
}`):''}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(image);
  if(id.x>=dims.x||id.y>=dims.y){return;}
  let p=vec2i(i32(id.x),i32(id.y));
  let j=layoutXR.w+layoutXR.x*id.y+id.x*2u;
  ${write?`
  let raw=textureLoad(image,p,0);
  let rgb=${srgb?'toSrgb(raw.rgb)':'raw.rgb'};
  let c=vec4f(rgb,saturate(raw.a));
  let q=vec4u(round(clamp(c*510.0+384.0,vec4f(0.0),vec4f(1023.0))));
  data[j]=(q.b<<6u)|(q.g<<22u);
  data[j+1u]=(q.r<<6u)|(q.a<<22u);`:`
  let w0=data[j];
  let w1=data[j+1u];
  let b=f32((w0>>6u)&1023u);
  let g=f32((w0>>22u)&1023u);
  let r=f32((w1>>6u)&1023u);
  let a=f32((w1>>22u)&1023u);
  let c=(vec4f(r,g,b,a)-384.0)/510.0;
  let rgb=${srgb?'fromSrgb(c.rgb)':'c.rgb'};
  textureStore(image,p,vec4f(rgb,saturate(c.a)));`}
}`;

// A whole alpha word belongs to one invocation. Preserve row padding,
// plane gaps and the unused high lanes in the last word of odd-width rows.
export function syncXR(cmd,t,write,get,encoder,scratch,reserve,overwrite=false){
  const {gpu}=cmd,{id,offset,pitch,alpha,stride,end}=t.linear;
  const size=end-offset;
  const buffer=get(id,offset,size,overwrite);
  if(write&&!overwrite)get(id,offset,size,true);
  cmd.xrPipelines??=[];
  const pIdx=t.xr64?(2+(+!!t.xrSrgb)*2+(+write)):(+write);
  const pipeline=cmd.xrPipelines[pIdx]??=gpu.createComputePipeline({layout:'auto',
    compute:{module:gpu.createShaderModule({code:t.xr64?program64(write,!!t.xrSrgb):program(write)}),entryPoint:'main'}});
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
  pass.dispatchWorkgroups(Math.ceil(t.width/(t.xr64?8:32)),Math.ceil(t.height/8));
  pass.end();
  if(write&&!direct)encoder.copyBufferToBuffer(target,0,buffer,offset,size);
}
