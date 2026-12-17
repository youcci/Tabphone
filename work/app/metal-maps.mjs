// VectorKit's vertex descriptor specifies the position and optional UV stream.
// The offsets below mirror the checked AIR layouts in maps.rs.
import {check} from './metal-wire.mjs';
import {sampledView} from './metal-view.mjs';
import {priorSamples} from './metal-siri.mjs';

// Paired stage IDs match metal-bridge/src/vector.rs.
const vectors=[
  'PolygonFill::polygonFill',
  'PolygonAnimatableFill::polygonAnimatableFill',
  'PolygonSolidFill::polygonSolidFill',
  'PolygonStroke::polygonStroke',
  'PolygonAnimatableStroke::polygonAnimatableStroke',
  'SolidRibbon::solidRibbon',
  'PatternedRibbon::patternedRibbon',
  'GlyphWithNormalHalo::glyphWithNormalHalo',
  'Icon::icon',
  'Icon::shadow',
  'HillshadeFillMask::hillshadeFillMask',
  'Hillshade::hillshade',
  'GlowAlpha::glowAlpha',
  'Glow::glow',
  'Line::line'
];
export function mapProfile(vs,fs){
  if(vs==='Clear::clear_vertex'&&fs==='Clear::clear_fragment')return 74;
  if(vs==='Grid::grid_vertex'&&fs==='Grid::grid_fragment')return 76;
  if(vs==='ImageCopy::imageCopy_vertex'&&fs==='ImageCopy::imageCopy_fragment')return 78;
  const i=vectors.findIndex(name=>vs===name+'_vertex'&&fs===name+'_fragment');
  return i<0?0:160+i*2;
}

// Each stage has eight 512-byte Metal slots. Only copy words referenced
// by the specialized AIR program. A disabled feature may leave its slot nil.
export function vectorLayout(vs,fs){
  const words=new Map(),samples=[];
  let prelude='';
  for(const [stage,slots] of [['V',vs],['F',fs]]){
    for(let i=0;i<8;i++){
      if(slots[i])words.set((stage==='V'?0:8)+i,slots[i]);
      if(!(slots[8]&(1<<i)))continue;
      const name='map'+stage+'Tex'+i;
      const binding=1+2*samples.length,sampler=!!(slots[8]&(256<<i));
      samples.push({vertex:stage==='V',i,binding,sampler});
      prelude+='@group(0) @binding('+binding+') var '+name+':texture_2d<f32>;\n';
      if(sampler)prelude+='@group(0) @binding('+(binding+1)+') var map'+stage+'Sampler'+i+':sampler;\n';
    }
  }
  let size=0;
  for(const [n,bytes] of words)size=Math.max(size,n*512+16*Math.ceil(bytes/16));
  if(size)prelude+='@group(0) @binding(0) var<uniform> metalData:array<vec4u,'+size/16+'>;\n';
  const prior=!!(fs[8]&65536);
  if(prior)prelude+='@group(0) @binding(33) var mapPrior:texture_multisampled_2d<f32>;\n';
  return {words,samples,size,prelude,prior};
}
export function mapPrelude(profile){
  const grid=profile===76,image=profile===78;
  return `
struct AirVertex {
  @builtin(position) f0:vec4f,
  ${image?'@location(0) f1:vec2f':grid?'@location(0) f1:vec4f':''}
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,${grid?46:4}>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
@vertex fn vs(@location(0) p:${grid?'vec4f':'vec2f'}${image?',@location(1) uv:vec2f':''})->AirVertex {
  return airVertex(p${image?',uv':''});
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  return airFragment(v.f0${grid||image?',v.f1':''});
}
`;
}
export function mapBindings(render,pipe,entries,copy){
  const {vertex,fragment}=render;
  if(pipe.vector){
    if(pipe.vector.prior)entries.push({binding:33,resource:priorSamples(render)});
    for(const [n,bytes] of pipe.vector.words)copy(n<8?vertex:fragment,n%8,n*512,bytes);
    for(const {vertex:vs,i,binding,sampler} of pipe.vector.samples){
      const t=(vs?render.vertexTextures:render.textures).get(i);
      const s=(vs?render.vertexSamplers:render.samplers).get(i);
      check(t?.kind==='texture'&&!t.packed&&!t.volume&&t.slices===1&&t.samples===1&&
        t.handle!==render.target.handle,'vector texture '+i);
      if(!render.inputs.has(t))render.sync(t,false);
      render.inputs.add(t);
      entries.push({binding,resource:sampledView(render,t)});
      if(sampler){
        check(s?.kind==='sampler'&&s.normalized,'vector sampler '+i);
        entries.push({binding:binding+1,resource:s.state});
      }else{
        const d=s?.descriptor;
        check(vs&&i===7&&s?.normalized&&d?.magFilter==='nearest'&&d.minFilter==='nearest'&&
          d.addressModeU==='clamp-to-edge'&&d.addressModeV==='clamp-to-edge','label transform sampler');
      }
    }
  }else if(pipe.maps===74){
    copy(vertex,1,0,32);copy(fragment,1,32,32);
  }else if(pipe.maps===76){
    copy(vertex,1,0,80);copy(vertex,3,80,80);copy(vertex,4,160,64);
    copy(fragment,0,224,80);copy(fragment,1,304,64);
    if(pipe.spline)copy(vertex,2,368,368);
  }else{
    const t=render.textures.get(0),sampler=render.samplers.get(0);
    check(sampler?.kind==='sampler'&&sampler.normalized&&t?.kind==='texture'&&!t.packed&&!t.volume&&
      t.slices===1&&t.samples===1&&t!==render.target,'image copy resources');
    if(!render.inputs.has(t))render.sync(t,false);
    render.inputs.add(t);
    entries.push({binding:1,resource:sampledView(render,t)},{binding:2,resource:sampler.state});
  }
}
