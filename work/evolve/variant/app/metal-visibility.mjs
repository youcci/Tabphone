import {check,u32,u64} from './metal-wire.mjs';

export function visibilityBuffer(v,objects,at){
  const id=u64(v,at),type=u32(v,at+8),buffer=objects.get(id);
  check(buffer?.kind==='buffer'&&type<=1&&!u32(v,at+12),'visibility buffer');
  return {id,size:buffer.size,accumulate:type===1};
}

export function visibilityMode(v,buffer){
  check(v.byteLength===16&&u64(v,0)<=1,'visibility mode');
  if(!u64(v,0))return undefined;
  const offset=u64(v,8);
  check(buffer&&!(offset%8)&&offset+8<=buffer.size,'visibility offset');
  return offset;
}

// Give each draw a separate query, even across a framebuffer-fetch pass
// split. Reduce all queries that share a Metal offset to a single uint64
// Boolean. Counting mode requires sample counts that WebGPU can't promise.
const reduce=`
@group(0) @binding(0) var<storage,read> values:array<vec2u>;
@group(0) @binding(1) var<storage,read> slots:array<u32>;
@group(0) @binding(2) var<storage,read_write> output:array<vec2u>;
@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) id:vec3u) {
  var visible=any(output[id.x]!=vec2u(0));
  for(var i=0u;i<arrayLength(&slots);i++) {
    visible=visible || (slots[i]==id.x && any(values[i]!=vec2u(0)));
  }
  output[id.x]=vec2u(select(0u,1u,visible),0u);
}`;

export function visibilityQueries(render){
  const {cmd,draws,encoder,visibility,scratch,reserve,get}=render;
  const {gpu}=cmd;
  const offsets=new Map(),slots=[];
  for(const d of draws){
    if(d.offset===undefined)continue;
    if(!offsets.has(d.offset))offsets.set(d.offset,offsets.size);
    const n=d.pipe.luma?d.count/3:1;
    check(Number.isInteger(n)&&slots.length+n<=160,'visibility queries');
    for(let i=0;i<n;i++)slots.push(offsets.get(d.offset));
  }
  const count=slots.length;
  if(!count)return;
  reserve(count*12+offsets.size*8);
  const set=gpu.createQuerySet({type:'occlusion',count});
  scratch.push(set);
  let index=0;
  return {set,begin(pass){pass.beginOcclusionQuery(index++);},resolve(){
    check(index===count,'query count');
    const storage=(size,usage,init)=>{
      const buffer=gpu.createBuffer({size,usage:GPUBufferUsage.STORAGE|usage,mappedAtCreation:!!init});
      scratch.push(buffer);
      if(init){new Uint32Array(buffer.getMappedRange()).set(init);buffer.unmap();}
      return buffer;
    };
    const results=storage(8*count,GPUBufferUsage.QUERY_RESOLVE);
    const indices=storage(4*count,0,slots);
    const output=storage(offsets.size*8,GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST);
    encoder.resolveQuerySet(set,0,count,results,0);
    if(visibility.accumulate){
      for(const [at,i] of offsets)encoder.copyBufferToBuffer(get(visibility.id,at,8),at,output,i*8,8);
    }else encoder.clearBuffer(output);
    cmd.reduceVisibility??=gpu.createComputePipeline({layout:'auto',
      compute:{module:gpu.createShaderModule({code:reduce}),entryPoint:'main'}});
    const group=gpu.createBindGroup({layout:cmd.reduceVisibility.getBindGroupLayout(0),
      entries:[results,indices,output].map((buffer,binding)=>({binding,resource:{buffer}}))});
    const pass=encoder.beginComputePass();
    pass.setPipeline(cmd.reduceVisibility);pass.setBindGroup(0,group);
    pass.dispatchWorkgroups(offsets.size);pass.end();
    for(const [at,i] of offsets)encoder.copyBufferToBuffer(output,8*i,get(visibility.id,at,8,true),at,8);
  }};
}
