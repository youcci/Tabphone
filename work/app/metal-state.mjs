import {alphaBlur} from './metal-blur.mjs';
import {gpuView} from './metal-view.mjs';
import {samplingMode} from './metal-sampling.mjs';
import {check,u32,u64} from './metal-wire.mjs';

const compare=['never','less','equal','less-equal','greater','not-equal','greater-equal','always'];
const stencil=['keep','zero','replace','increment-clamp','decrement-clamp','invert','increment-wrap','decrement-wrap'];
export function depthState(v){
  check(v.byteLength===80&&u32(v,28)<=1&&[24,32,36,40,44,56,60,64,68].every(p=>u32(v,p)<=7),
    'depth stencil descriptor');
  const face=p=>({
    compare:compare[u32(v,p)],failOp:stencil[u32(v,p+4)],
    depthFailOp:stencil[u32(v,p+8)],passOp:stencil[u32(v,p+12)]
  });
  return {kind:'depthStencil',size:0,depthCompare:compare[u32(v,24)],depthWriteEnabled:!!u32(v,28),
    stencilFront:face(32),stencilBack:face(56),read:[u32(v,48),u32(v,72)],write:[u32(v,52),u32(v,76)]};
}

export function depthAttachment(v,objects){
  const depth=u64(v,24),stencil=u64(v,88);
  if(!depth&&!stencil)return null;
  check(!depth||!stencil||depth===stencil,'separate depth and stencil textures');
  const t=objects.get(depth||stencil);
  check(t?.aspect,'invalid depth stencil texture');
  const item={view:gpuView(t,0,1)};
  let depthStore=0,depthResolve=null;
  function init(name,p,offset){
    const resolveId=u64(v,p+8);
    check(name==='depth'||!resolveId,name+' subresource');
    check([8,12,16,20].every(i=>!u32(v,offset+i)),name+' subresource');
    const load=u32(v,offset),store=u32(v,offset+4);
    if(name==='depth'){
      check(load<=2&&store<=4,'depth load/store');
      depthStore=store;
      if(resolveId){
        const r=objects.get(resolveId);
        const rLevel=u32(v,72),rSlice=u32(v,76),filter=u32(v,84);
        check(r?.kind==='texture'&&r.aspect&&r.format.startsWith('depth')&&
          t.samples===4&&r.samples===1&&rLevel<r.mips&&rSlice<(r.slices??1)&&
          Math.max(1,r.width>>rLevel)===t.width&&Math.max(1,r.height>>rLevel)===t.height&&
          !u32(v,80)&&filter<=2,'depth resolve target');
        depthResolve={target:r,level:rLevel,slice:rSlice,filter};
      }
    }else{
      check(load<=2&&(store<=1||store===4),name+' load/store');
    }
    item[name+'LoadOp']=load===1?'load':'clear';
    item[name+'StoreOp']=(store===1||store===2||store===3)?'store':'discard';
  }
  if(depth){
    check(t.format.startsWith('depth'),'missing depth aspect');
    init('depth',24,48);
    const clear=v.getFloat64(40,true);
    item.depthClearValue=u32(v,48)===2?clear:1;
    check(item.depthClearValue>=0&&item.depthClearValue<=1,'depth clear value');
  }else if(t.format.startsWith('depth'))item.depthReadOnly=true;
  if(stencil){
    check(t.format.endsWith('stencil8'),'missing stencil aspect');
    init('stencil',88,104);
    item.stencilClearValue=u32(v,144);
  }else if(t.format.endsWith('stencil8'))item.stencilReadOnly=true;
  return {texture:t,item,depthStore,depthResolve};
}

const depthResolveShaders=[
  // filter 0: Sample0
  `@group(0) @binding(0) var src:texture_depth_multisampled_2d;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[i],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@builtin(frag_depth) f32 {
  return textureLoad(src,vec2i(p.xy),0);
}`,
  // filter 1: Min
  `@group(0) @binding(0) var src:texture_depth_multisampled_2d;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[i],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@builtin(frag_depth) f32 {
  let c=vec2i(p.xy);
  return min(min(textureLoad(src,c,0),textureLoad(src,c,1)),min(textureLoad(src,c,2),textureLoad(src,c,3)));
}`,
  // filter 2: Max
  `@group(0) @binding(0) var src:texture_depth_multisampled_2d;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[i],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@builtin(frag_depth) f32 {
  let c=vec2i(p.xy);
  return max(max(textureLoad(src,c,0),textureLoad(src,c,1)),max(textureLoad(src,c,2),textureLoad(src,c,3)));
}`
];

export function resolveDepthAttachment(cmd,encoder,depth,sync){
  if(!depth||!(depth.depthStore&2))return;
  const r=depth.depthResolve;
  check(r?.target,'missing depth resolve attachment');
  const {gpu}=cmd;
  const owner=cmd.memory?.device??cmd;
  const cache=owner.depthResolvePipelines??=new Map();
  const key=r.target.format+'/'+r.filter;
  let pipe=cache.get(key);
  if(!pipe){
    const module=gpu.createShaderModule({label:'Metal MSAA depth resolve',code:depthResolveShaders[r.filter]||depthResolveShaders[0]});
    pipe=gpu.createRenderPipeline({
      layout:'auto',
      vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[]},
      depthStencil:{format:r.target.format,depthWriteEnabled:true,depthCompare:'always'},
    });
    cache.set(key,pipe);
  }
  const srcView=depth.texture.handle.createView({aspect:'depth-only',baseMipLevel:depth.texture.baseMip??0,mipLevelCount:1,baseArrayLayer:depth.texture.baseSlice??0,arrayLayerCount:1});
  const dstView=r.target.handle.createView({
    dimension:'2d',
    baseMipLevel:(r.target.baseMip??0)+r.level,mipLevelCount:1,
    baseArrayLayer:(r.target.baseSlice??0)+r.slice,arrayLayerCount:1,
  });
  const ds={view:dstView,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'};
  if(r.target.format.endsWith('stencil8'))ds.stencilReadOnly=true;
  const group=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:srcView}]});
  const pass=encoder.beginRenderPass({colorAttachments:[],depthStencilAttachment:ds});
  pass.setPipeline(pipe);
  pass.setBindGroup(0,group);
  pass.draw(3);
  pass.end();
  sync(r.target,true);
}

// Metal keeps these states independent of the pipeline. WebGPU bakes them
// into the pipeline, so build a variant lazily for each effective state.
export function drawPipeline(render,primitive=3,index){
  const {pipeline:pipe,cmd,depth,ds,frontFace,cullMode,bias}=render;
  check((depth?.texture.format||null)===pipe.depthFormat,'incompatible depth format');
  const topology=['point-list','line-list','line-strip','triangle-list','triangle-strip'][primitive];
  check(topology,'primitive type');
  const primary=pipe.fixed&&pipe.sampled||pipe.maps===78||pipe.blur&&!alphaBlur(pipe.blur);
  const sourceMode=primary?samplingMode(render.samplers.get(0),render.textures.get(pipe.maps?0:3)):0;
  const auxMode=pipe.fixed&&pipe.secondSampler?samplingMode(render.samplers.get(1),render.textures.get(4)):0;
  if(!sourceMode&&!auxMode&&!render.unclippedDepth&&!depth&&frontFace==='cw'&&cullMode==='none'&&primitive===3)return pipe.pipeline;
  const variants=pipe.variants;
  const indexedStrip=!!(index&&(primitive===2||primitive===4));
  const simpleKey=(!depth&&!render.unclippedDepth&&!indexedStrip)
    ?(primitive|(frontFace==='ccw'?8:0)|(cullMode==='front'?16:cullMode==='back'?32:0)|(sourceMode<<6)|(auxMode<<12))
    :null;
  if(simpleKey!==null){
    const hit=variants.get(simpleKey);
    if(hit)return hit;
  }
  const desc={...pipe.descriptor,primitive:{frontFace,cullMode,topology}};
  if(sourceMode||auxMode){
    const constants={};
    if(sourceMode)constants.sourceMode=sourceMode;
    if(auxMode)constants.auxMode=auxMode;
    desc.fragment={...desc.fragment,constants};
  }
  if(render.unclippedDepth)desc.primitive.unclippedDepth=true;
  if(indexedStrip)desc.primitive.stripIndexFormat=index.format;
  if(depth){
    const {item,texture:{format}}=depth;
    const state=desc.depthStencil={format};
    if(format.startsWith('depth')){
      state.depthWriteEnabled=!item.depthReadOnly&&!!ds?.depthWriteEnabled;
      state.depthCompare=item.depthReadOnly?'always':ds?.depthCompare??'always';
      if(bias)Object.assign(state,bias);
    }
    if(format.endsWith('stencil8')&&!item.stencilReadOnly&&ds){
      check(ds.read[0]===ds.read[1]&&ds.write[0]===ds.write[1],'separate stencil masks');
      Object.assign(state,{stencilFront:ds.stencilFront,stencilBack:ds.stencilBack,
        stencilReadMask:ds.read[0],stencilWriteMask:ds.write[0]});
    }
  }
  const key=simpleKey!==null?simpleKey:JSON.stringify([desc.primitive,desc.depthStencil,sourceMode,auxMode]);
  if(!variants.has(key)){
    check(variants.size<64,'raster state limit');
    const shared=pipe.sharedVariants;
    const sharedHit=shared?.get(key);
    if(sharedHit){
      variants.set(key,sharedHit);
      const p=cmd.memory?.device?.profile;
      if(p)p.variantCacheHits=(p.variantCacheHits||0)+1;
      return sharedHit;
    }
    const p=cmd.memory?.device?.profile;
    const t0=p?performance.now():0;
    const compiled=cmd.gpu.createRenderPipeline(desc);
    variants.set(key,compiled);
    if(shared&&shared.size<128)shared.set(key,compiled);
    if(p){
      p.variantCompiles=(p.variantCompiles||0)+1;
      p.variantCompileMs=(p.variantCompileMs||0)+(performance.now()-t0);
    }
    return compiled;
  }
  return variants.get(key);
}

// A set*SamplerState call with LOD limits changes this binding only.
// The original sampler can stay live at a different slot or in a draw
// already encoded in this pass. Nil IDs unbind the corresponding slot.
export function bindSamplers(cmd,v,table,clamped){
  const first=u64(v,0),n=u64(v,8),stride=clamped?16:8;
  check(first+n<=16&&v.byteLength===16+stride*n,'sampler binding');
  for(let i=0;i<n;i++){
    const p=16+i*stride,id=u64(v,p),original=cmd.objects.get(id);
    check(!id||original?.kind==='sampler','unknown sampler');
    let sampler=id?original:undefined;
    if(sampler&&clamped){
      const min=v.getFloat32(p+8,true),max=v.getFloat32(p+12,true);
      check(min>=0&&Number.isFinite(max)&&min<=max,'sampler LOD clamps');
      if(original.mips){
        if(min===original.descriptor.lodMinClamp&&max===original.descriptor.lodMaxClamp){
          sampler=original;
        }else{
          const cache=original._lodCache??=new Map();
          const key=min+'|'+max;
          let cached=cache.get(key);
          if(!cached){
            const descriptor={...original.descriptor,lodMinClamp:min,lodMaxClamp:max};
            cached={...original,descriptor,state:cmd.gpu.createSampler(descriptor)};
            if(cache.size>=64)cache.delete(cache.keys().next().value);
            cache.set(key,cached);
          }
          sampler=cached;
        }
      }
    }
    if(table instanceof Map)table.set(first+i,sampler);
    else table[first+i]=sampler;
  }
}
