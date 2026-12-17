import {gpuView} from './metal-view.mjs';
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
  function init(name,p,offset){
    check(!u64(v,p+8)&&[8,12,16,20].every(i=>!u32(v,offset+i)),name+' subresource');
    const load=u32(v,offset),store=u32(v,offset+4);
    check(load<=2&&(store<=1||store===4),name+' load/store');
    item[name+'LoadOp']=load===1?'load':'clear';
    item[name+'StoreOp']=store===1?'store':'discard';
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
  return {texture:t,item};
}

// Metal keeps these states independent of the pipeline. WebGPU bakes them
// into the pipeline, so build a variant lazily for each effective state.
export function drawPipeline(render,primitive=3,index){
  const {pipeline:pipe,cmd,depth,ds,frontFace,cullMode,bias}=render;
  check((depth?.texture.format||null)===pipe.depthFormat,'incompatible depth format');
  const topology=['point-list','line-list','line-strip','triangle-list','triangle-strip'][primitive];
  check(topology&&(!pipe.luma||primitive===3),'primitive type');
  if(!render.unclippedDepth&&!depth&&frontFace==='cw'&&cullMode==='none'&&primitive===3)return pipe.pipeline;
  const desc={...pipe.descriptor,primitive:{frontFace,cullMode,topology}};
  if(render.unclippedDepth)desc.primitive.unclippedDepth=true;
  if(index&&(primitive===2||primitive===4))desc.primitive.stripIndexFormat=index.format;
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
  const key=JSON.stringify([desc.primitive,desc.depthStencil]);
  const variants=pipe.variants;
  if(!variants.has(key)){
    check(variants.size<64,'raster state limit');
    variants.set(key,cmd.gpu.createRenderPipeline(desc));
  }
  return variants.get(key);
}
