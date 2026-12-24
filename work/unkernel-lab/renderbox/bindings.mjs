// SPDX-License-Identifier: AGPL-3.0-only
// Only the verified shader pairs accept RenderBox's manual vertex fetch.
export function pair(vs,fs){
  if(vs==='plane__vertex'&&fs==='plane_color_fragment')return 160;
  if(vs==='path_exterior_vertex'&&fs==='path_exterior_fragment')return 162;
  if(vs==='plane__vertex'&&fs==='filter_distance_fragment')return 164;
  if(vs==='plane__vertex'&&fs==='accumulator_coverage_fragment_depth')return 165;
  if(vs==='plane__vertex'&&fs==='filter_blur_fragment')return 166;
  if(vs==='plane__vertex'&&fs==='accumulator_color_fragment')return 167;
  if(vs==='plane_image_stretch_vertex'&&fs==='plane_image_stretch_fragment')return 168;
  if(vs==='plane__vertex'&&fs==='filter_color_fragment')return 170;
  if(vs==='primitive_image_vertex'&&fs==='primitive_image_fragment')return 171;
  if(vs==='primitive_image_vertex'&&fs==='primitive_image_fragment_depth')return 173;
  if(vs==='primitive__vertex'&&fs==='primitive_color_fragment')return 174;
  if(vs==='primitive_gradient_vertex'&&fs==='primitive_gradient_fragment')return 176;
  if(vs==='custom_effect_vertex'&&fs==='custom_effect_fragment')return 178;
  if(vs==='alpha_effect_vertex'&&fs==='alpha_effect_fragment')return 180;
  if(vs==='primitive_custom_vertex'&&fs==='primitive_custom_fragment_depth')return 182;
  if(vs==='primitive_gradient_vertex'&&fs==='primitive_gradient_fragment_depth')return 184;
  if(vs==='plane__vertex'&&fs==='spill_fragment')return 185;
  if(vs==='primitive__vertex'&&fs==='primitive_coverage_fragment_depth')return 186;
  if(vs==='path_edges_vertex'&&fs==='vertex_only')return 187;
  if(vs==='path_interior_vertex'&&fs==='path_interior_fragment')return 188;
  if(vs==='path_distance_vertex'&&fs==='path_distance_fragment')return 190;
  if(vs==='plane__vertex'&&fs==='resolve_color_fragment')return 192;
  return 0;
}

// Unified metal-bridge places RenderBox profiles at 200..229 (offset +40 from
// internal pair IDs 160..189) so VectorKit Apple Maps (160..189) and RenderBox
// coexist inside one tabphone_metal.wasm binary.
const RB_STAGE_OFFSET=40;
export function stages(profile){
  let pair;
  switch(profile){
    case 160:case 162:case 168:case 171:case 174:case 176:case 178:case 180:case 182:pair=[profile,profile+1];break;
    case 173:pair=[171,173];break;
    case 184:pair=[176,184];break;
    case 186:pair=[174,186];break;
    case 187:pair=[187,null];break;
    case 188:pair=[188,189];break;
    case 190:pair=[190,191];break;
    case 192:pair=[193,192];break;
    default:pair=[160,profile];break;
  }
  return [pair[0]+RB_STAGE_OFFSET,pair[1]===null?null:pair[1]+RB_STAGE_OFFSET];
}

// Metal's linked functions are keyed by both complete, immutable library
// objects. On a stage cache hit do not allocate another copy of either.
const pairs=new WeakMap();
export function link(profile,cmd,v,str,base){
  const u=p=>v.getUint32(p,true),at=u(456);
  if(u(452)||u(460)!==1||at<496||at+48>v.byteLength||
    u(at+20)||u(at+24)!==1||u(at+28)||u(at+36)||
    str(at+40)!=='custom_fn'||str(at+8)!==(profile===178?'clampToEdges_v1':'glassHighlight_v1'))
    throw Error('RenderBox private function');
  const id=Number(v.getBigUint64(at,true));
  const extra=Number.isSafeInteger(id)&&cmd.objects.get(id);
  for(const lib of [base,extra])if(lib?.kind!=='library'||lib.next!==lib.size||
    !lib.size||lib.bytes?.byteLength!==lib.size)throw Error('RenderBox private library');
  const size=4+base.size+extra.size;
  if(size>32*1024*1024)throw Error('RenderBox combined size');
  if(!pairs.has(base))pairs.set(base,new WeakMap());
  const cache=pairs.get(base);
  if(!cache.has(extra))cache.set(extra,{kind:'library',size,next:size,get bytes(){
    const joined=new Uint8Array(size);
    new DataView(joined.buffer).setUint32(0,base.size,true);
    joined.set(base.bytes,4);
    joined.set(extra.bytes,4+base.size);
    return joined;
  }});
  return cache.get(extra);
}

// The two image stages share one specialization. Reject mismatched stages
// even if each was accepted independently by the translation cache.
export function primitiveMode(profile,target,desc,vs,fs){
  const u=(at)=>desc.getUint32(at,true);
  const view=new DataView(fs.buffer,fs.byteOffset,fs.byteLength);
  const mode=view.getUint32(8,true);
  if(profile===171||profile===173){
    if(vs.length!==40||fs.length!==40||vs.subarray(0,24).some((b,i)=>b!==fs[i]))
      throw Error('RenderBox image stage constants');
    const format=({1112074:10,63568:80,63578:90,63603:115,64030:542,64038:550,64042:554})[view.getUint32(16,true)];
    const layer=[1083179143,1074790535,1083179079,1074790471,9437255].includes(mode)||(mode===1639495||mode===1115207)&&view.getUint32(12,true)===163840;
    if(u(128)!==format||target!==(profile===173?105:mode===1639495&&layer?80:format)||
      profile===171&&layer!==(u(100)===3&&!!u(240))||
      layer&&(u(240)!==15||u(212)!==1||u(216)!==1||u(220)!==5||u(228)!==1||u(232)!==5))
      throw Error('RenderBox image format');
  }else if(profile===184||profile===186){
    if(target!==105||u(128)!==115)throw Error('RenderBox primitive depth format');
  }else if(target!==(profile===174?(mode===18629?542:550):view.getUint32(16,true)===63568?80:view.getUint32(16,true)===64030?542:view.getUint32(16,true)===64042?554:115))throw Error('RenderBox shape format');
  if(profile===176){
    const layer=[180224,32768].includes(view.getUint32(12,true));
    if(layer!==(u(100)===3&&!!u(240))||layer&&(u(128)!==115||u(240)!==15))throw Error('RenderBox gradient slot');
  }
  if((profile===174&&mode!==18629||[58720390,58720326,61870342].includes(mode)||profile===171&&[147456,1654784].includes(view.getUint32(12,true)))&&(u(100)<2||u(168)!==105))
    throw Error('RenderBox primitive mask');
  return mode;
}

function bindSampler(render,t,entries,uniforms,offset,uOff=0){
  const sampler=render.samplers.get(0);
  if(sampler?.kind!=='sampler'||sampler.addressFlags)throw Error('RenderBox image sampler');
  let mode=Number(sampler.normalized);
  if(sampler.cubicState){
    if(/^(r|rg|rgba)16float$/.test(t?.format))mode=2;
    else if(/^(r8|rg8|rgba8|bgra8|rgb10a2)unorm(-srgb)?$/.test(t?.format))mode=3;
    else if(!/^(r|rg|rgba)32float$/.test(t?.format))throw Error('RenderBox cubic format');
  }
  render.cmd.gpu.queue.writeBuffer(uniforms,uOff+offset,new Uint32Array([mode]));
  entries.push({binding:2,resource:sampler.cubicState??sampler.state});
}

// Byte 120 is past the live vertex and filter words in both layouts.
function bindTransfer(render,entries,uniforms,uOff=0,binding=5){
  const {cmd}=render,{gpu}=cmd;
  const [id,offset]=render.fragment.get(5)??[];
  const table=cmd.objects.get(id);
  if(table?.kind!=='buffer'||!Number.isSafeInteger(offset)||offset<0||offset%4||
    offset+16384>table.size)throw Error('RenderBox transfer table');
  const aligned=offset-offset%gpu.limits.minStorageBufferOffsetAlignment;
  const skip=offset-aligned;
  const buffer=render.get(id,offset,16384);
  gpu.queue.writeBuffer(uniforms,uOff+120,new Uint32Array([skip/4]));
  entries.push({binding,resource:{buffer,offset:aligned,size:skip+16384}});
}

function bindPrimitive(render,pipe,entries,copy,uniforms,sampledView,uOff=0){
  const {cmd}=render,{gpu}=cmd,profile=pipe.rb;
  const image=profile===171||profile===173;
  const solid=profile===174||profile===186;
  const transfer=[76546119,1083179143,1083179079,9437255,277872711].includes(pipe.rbMode);
  // Only live AIR loads are copied. The fragment may have a different
  // transform, opacity or clip rectangle from the vertex binding.
  copy(render.vertex,0,0,solid?72:108);
  copy(render.fragment,0,256,profile===186?88:solid?92:transfer?192:image?132:140);
  if(pipe.readMask&&render.colors[1]?.t.format!=='rg32float')
    throw Error('RenderBox primitive mask');
  if(solid)return;
  const t=render.textures.get(image?0:3);
  if(t?.kind!=='texture'||t.packed||t.volume||t.slices!==1||t.samples!==1||t.aspect||
    /[us]int$/.test(t.format)||t.handle===render.colors[pipe.slot].t.handle)
    throw Error('RenderBox primitive texture');
  if(!render.inputs.has(t))render.sync(t,false);
  render.inputs.add(t);
  entries.push({binding:image?1:6,resource:sampledView(render,t)});
  if(image){
    bindSampler(render,t,entries,uniforms,244,uOff);
    if(transfer)bindTransfer(render,entries,uniforms,uOff);
    return;
  }
  bindGradient(render,pipe,entries,uniforms,uOff);
}

function bindGradient(render,pipe,entries,uniforms,uOff=0){
  const {cmd}=render,{gpu}=cmd;
  const oklab=pipe.rbMode===25624646||pipe.rbMode===8847430;
  const linear=pipe.rb===180||oklab;
  entries.push({binding:4,resource:cmd.rbNoise??=gpu.createSampler({
    addressModeU:'repeat',addressModeV:'repeat',minFilter:'linear',magFilter:'linear'})});
  if(!linear&&![58720390,58720326,58721350,61870342].includes(pipe.rbMode))return;
  const [id,offset]=render.fragment.get(3)??[];
  const stops=cmd.objects.get(id);
  // Packed half4 coefficients can start on a four-byte boundary.
  if(stops?.kind!=='buffer'||!Number.isSafeInteger(offset)||offset<0||offset%4)
    throw Error('RenderBox gradient buffer');
  const aligned=offset-offset%gpu.limits.minStorageBufferOffsetAlignment;
  const skip=offset-aligned;
  const stride=pipe.rbMode===8847430?4:linear?8:32;
  const size=Math.min(32768*stride,Math.floor((stops.size-offset)/stride)*stride);
  if(size<(pipe.rbMode===8847430?32:linear?16:32))throw Error('RenderBox gradient range');
  const buffer=render.get(id,offset,size);
  gpu.queue.writeBuffer(uniforms,uOff+(pipe.rb===180?168:248),new Uint32Array([skip/4]));
  entries.push({binding:5,resource:{buffer,offset:aligned,size:skip+size}});
  if(oklab)bindTransfer(render,entries,uniforms,uOff,7);
}

export function bind(render,pipe,entries,copy,uniforms,instances,firstInstance,sampledView,uOff=0){
  const profile=pipe.rb;
  if(profile>=178&&profile<=182){
    const primitive=profile===182;
    copy(render.vertex,0,0,primitive?108:52);
    const ramp=profile===180&&pipe.slot===2;
    copy(render.fragment,0,primitive?256:64,primitive?156:ramp?100:profile===180?84:112);
    if(profile===180&&!ramp)return;
    const t=render.textures.get(ramp?3:0);
    if(t?.kind!=='texture'||t.packed||t.volume||t.slices!==1||t.samples!==1||t.aspect||
      /[us]int$/.test(t.format)||t.handle===render.colors[pipe.slot].t.handle)
      throw Error('RenderBox effect texture');
    if(!render.inputs.has(t))render.sync(t,false);
    render.inputs.add(t);
    entries.push({binding:ramp?6:1,resource:sampledView(render,t)});
    if(ramp)return bindGradient(render,pipe,entries,uniforms,uOff);
    if(!primitive)entries.push({binding:2,resource:render.cmd.edgeSampler??=
      render.cmd.gpu.createSampler({minFilter:'linear',magFilter:'linear'})});
    return;
  }
  if(profile===185){
    const layer=render.colors[2],t=layer?.t,primary=render.target;
    if(!t||layer.resolve||(t.format!==primary.format&&!(primary.format==='rgba16float'&&t.format==='bgra8unorm'))||t.samples!==1||t.handle===primary.handle||
       t.width!==primary.width||t.height!==primary.height||
       pipe.readMask&&render.colors[1]?.t.format!=='rg32float')throw Error('RenderBox spill targets');
    copy(render.vertex,0,0,28);
    copy(render.fragment,0,32,32);
    return;
  }
  if(profile>=171&&profile<187)return bindPrimitive(render,pipe,entries,copy,uniforms,sampledView,uOff);
  if(profile===170){
    if(pipe.rbMode===14876700)bindTransfer(render,entries,uniforms,uOff);
    if(pipe.readMask&&render.colors[1]?.t.format!=='rg32float')throw Error('RenderBox matrix mask');
    copy(render.vertex,0,0,28);
    copy(render.fragment,0,32,72);
    return;
  }
  if(profile===165||profile===167){
    copy(render.vertex,0,0,28);
    if(profile===167&&render.colors[1]?.t.format!=='rg32float')throw Error('RenderBox resolve mask');
    if(profile===167&&pipe.slot===2){
      const t=render.colors[2]?.t;
      if(t?.width!==render.target.width||t?.height!==render.target.height)throw Error('RenderBox secondary color');
    }
    copy(render.fragment,0,32,profile===167?44:40);
    return;
  }
  if(profile===164||profile===166||profile===168){
    if(profile===168){
      copy(render.vertex,0,0,60);
      bindSampler(render,render.textures.get(0),entries,uniforms,60,uOff);
    }else{
      copy(render.vertex,0,0,28);
      copy(render.fragment,0,32,profile===166?160:64);
    }
    if(profile===164&&(pipe.rbMode===31||pipe.rbMode===65567))return;
    for(let i=0;i<(pipe.rbMode===131103?2:1);i++){
      const t=render.textures.get(i);
      if(t?.kind!=='texture'||t.packed||t.volume||t.slices!==1||t.samples!==1||t.aspect||
        /[us]int$/.test(t.format)||t.handle===render.colors[pipe.slot].t.handle)
        throw Error('RenderBox input texture '+i);
      if(!render.inputs.has(t))render.sync(t,false);
      render.inputs.add(t);
      entries.push({binding:i+1,resource:sampledView(render,t)});
    }
    if(pipe.rbMode===131103||profile===166)entries.push({binding:3,resource:render.cmd.edgeSampler??=
      render.cmd.gpu.createSampler({minFilter:'linear',magFilter:'linear'})});
    return;
  }
  if(profile===160){
    copy(render.vertex,0,0,28);
    copy(render.fragment,0,28,36);
    return;
  }
  if(profile===192){
    const dst=render.textures.get(0);
    if(dst?.kind!=='texture'||dst.packed||dst.volume||dst.slices!==1||dst.samples!==1||
      dst.format!=='r8unorm'||dst.handle===render.target.handle||dst.width<3||dst.height<1)
      throw Error('RenderBox resolve color target');
    if(!render.inputs.has(dst))render.sync(dst,false);
    render.inputs.add(dst);
    copy(render.vertex,0,0,28);
    const vp=render.viewport;
    const vx=vp?vp[0]:0,vy=vp?vp[1]:0,vw=vp?vp[2]:render.target.width,vh=vp?vp[3]:render.target.height;
    const meta=new Float32Array([vx,vy,vw,vh,dst.width,dst.height]);
    render.cmd.gpu.queue.writeBuffer(uniforms,uOff+160,meta);
    return;
  }
  if(![162,187,188,190].includes(profile))throw Error('RenderBox bindings');
  copy(render.vertex,0,0,52);
  // The number of records comes from a buffer in GPU command order,
  // potentially after a blit. Bind the available tail and check the
  // header in WGSL. Account for WebGPU storage offset alignment explicitly.
  const [id,offset]=render.vertex.get(1)??[];
  const source=render.cmd.objects.get(id);
  if(source?.kind!=='buffer'||!Number.isSafeInteger(offset)||offset<0||offset%8)
    throw Error('RenderBox segment buffer');
  if(firstInstance+instances-1>Math.floor((0x7fffffff-32767)/(profile===187?32:profile===188?21:13)))throw Error('RenderBox path instance');
  const gpu=render.cmd.gpu;
  const aligned=offset-offset%gpu.limits.minStorageBufferOffsetAlignment;
  const skip=offset-aligned;
  const n=Math.floor((source.size-offset)/8)*8;
  if(n<24||n>32*1024*1024)throw Error('RenderBox segment range');
  const buffer=render.get(id,offset,n);
  gpu.queue.writeBuffer(uniforms,uOff+60,new Uint32Array([skip/8]));
  entries.push({binding:1,resource:{buffer,offset:aligned,size:skip+n}});
}

function blendFactorWGSL(f){
  switch(f){
    case 'zero':return 'vec2f(0.0)';
    case 'one':return 'vec2f(1.0)';
    case 'src':return 'src';
    case 'one-minus-src':return '(vec2f(1.0)-src)';
    case 'dst':return 'dst';
    case 'one-minus-dst':return '(vec2f(1.0)-dst)';
    default:throw Error('Unsupported emulated float32 blend factor '+f);
  }
}

// Programmable rg32float blend fallback for WebGPU adapters lacking float32-blendable.
// Reuses slot 1's framebuffer snapshot bound at @group(0) @binding(8).
export function wrapFloat32Blend(code,{blend,writeMask}){
  const match=/@fragment\s+fn\s+fs\s*\(([^)]*)\)\s*->\s*([^{]+)\{/.exec(code);
  if(!match)throw Error('Unable to wrap RenderBox fragment shader for float32 blend fallback');
  const [,rawParams,rawRet]=match;
  const params=rawParams.trim();
  const ret=rawRet.trim();
  const existingBind=/@group\(0\)\s+@binding\(8\)\s+var\s+(\w+)\s*:/.exec(code);
  const texName=existingBind?existingBind[1]:'_rbDstCov';
  const decl=existingBind?'':'@group(0) @binding(8) var _rbDstCov:texture_2d<f32>;\n';

  let wrapperParams=params,callArgs='',posExpr='';
  if(!params){
    wrapperParams='@builtin(position) _rbPos:vec4f';
    callArgs='';
    posExpr='_rbPos.xy';
  }else if(/@builtin\(\s*position\s*\)\s*(\w+)/.test(params)){
    const pname=/@builtin\(\s*position\s*\)\s*(\w+)/.exec(params)[1];
    callArgs=pname;
    posExpr=pname+'.xy';
  }else if(/@builtin\(\s*front_facing\s*\)\s*(\w+)/.test(params)){
    const fname=/@builtin\(\s*front_facing\s*\)\s*(\w+)/.exec(params)[1];
    wrapperParams=params+', @builtin(position) _rbPos:vec4f';
    callArgs=fname;
    posExpr='_rbPos.xy';
  }else{
    const sname=/^(\w+)\s*:/.exec(params)?.[1];
    if(!sname)throw Error('Unsupported RenderBox fragment params for float32 blend fallback');
    callArgs=sname;
    posExpr=sname+'.pos.xy';
  }

  const c=blend.color;
  let expr;
  if(c.operation==='max')expr='max(src,dst)';
  else if(c.operation==='min')expr='min(src,dst)';
  else{
    const sf=blendFactorWGSL(c.srcFactor),df=blendFactorWGSL(c.dstFactor);
    const a=`(src*${sf})`,b=`(dst*${df})`;
    expr=c.operation==='add'?`(${a}+${b})`:c.operation==='subtract'?`(${a}-${b})`:`(${b}-${a})`;
  }
  const writeR=!!(writeMask&1),writeG=!!(writeMask&2);
  const masked=`vec2f(${writeR?'blended.x':'dst.x'},${writeG?'blended.y':'dst.y'})`;

  const origFn=code.replace(match[0],`fn _rb_orig_fs(${params})->${ret.replace(/@location\(0\)\s*/,'')}{`);
  let body;
  if(ret.includes('@location(0)')){
    body=`  let src=_rb_orig_fs(${callArgs});
  let dst=textureLoad(${texName},vec2i(${posExpr}),0).rg;
  let blended=${expr};
  return ${masked};`;
  }else{
    const field=ret==='Accumulator'?'result':'mask';
    body=`  var out=_rb_orig_fs(${callArgs});
  let src=out.${field};
  let dst=textureLoad(${texName},vec2i(${posExpr}),0).rg;
  let blended=${expr};
  out.${field}=${masked};
  return out;`;
  }
  return `${origFn}\n${decl}@fragment fn fs(${wrapperParams})->${ret} {\n${body}\n}\n`;
}
