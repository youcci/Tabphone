import {check} from './metal-wire.mjs';

// WebGPU handles clamp, repeat and mirror-repeat natively. For Metal's
// mirror-once and border modes use clamp-to-edge plus shader addressing.
// Each axis occupies two bits. Bit 4 selects linear interpolation, bits
// 5 and 6 select the border color, and bit 7 preserves implicit alpha.
export function addressFlags(s,t,border,linear){
  const axis=n=>n===1?1:n===4?2:n===5?3:0;
  const mask=axis(s)|(axis(t)<<2);
  if(!mask)return 0;
  check(border<=2,'sampler border');
  return mask|(linear?16:0)|(border<<5);
}

export function samplingMode(sampler,texture){
  const flags=sampler?.addressFlags||0;
  if(!(flags&10))return flags;
  const {minFilter,magFilter,maxAnisotropy}=sampler.descriptor;
  check(minFilter===magFilter&&maxAnisotropy===1&&(!sampler.mips||texture?.mips===1),
    'filtered border mip chain');
  return flags|(!texture?.alphaOnly&&/^rg?\d/.test(texture?.format)?128:0);
}

// A clamped linear sample already contains the correct proportions of
// the in-range texels. Multiply by their coverage and mix in the border.
// At a texture corner both axes contribute half a texel.
export const addressWGSL=`
fn metalUV(p:vec2f,flags:u32)->vec2f {
  let axis=vec2u(flags,flags>>2u)&vec2u(3);
  return select(p,abs(p),axis==vec2u(1));
}
fn metalBorder(c:vec4f,p:vec2f,size:vec2u,flags:u32)->vec4f {
  if((flags&10u)==0u){return c;}
  let axis=vec2u(flags,flags>>2u)&vec2u(3);
  let inside=(p>=vec2f(0))&(p<vec2f(1));
  let nearest=select(vec2f(0),vec2f(1),inside);
  let linear=clamp(min(p,1.0-p)*vec2f(size)+0.5,vec2f(0),vec2f(1));
  let coverage=select(vec2f(1),select(nearest,linear,(flags&16u)!=0u),axis>=vec2u(2));
  let border=(flags>>5u)&3u;
  let color=select(vec4f(0,0,0,select(0.0,1.0,border==1u)),vec4f(1),border==2u);
  let zero=vec4f(0,0,0,select(0.0,1.0,(flags&128u)!=0u));
  let a=mix(select(zero,color,axis.x==3u),c,coverage.x);
  return mix(select(zero,color,axis.y==3u),a,coverage.y);
}
`;

export const fragmentSampling=addressWGSL+`
override sourceMode:u32=0u;
override auxMode:u32=0u;
fn metalGrad(t:texture_2d<f32>,s:sampler,flags:u32,p:vec2f,dx:vec2f,dy:vec2f)->vec4f {
  let c=textureSampleGrad(t,s,metalUV(p,flags),dx,dy);
  return metalBorder(c,p,textureDimensions(t),flags);
}
fn metalLevel(t:texture_2d<f32>,s:sampler,p:vec2f,lod:f32)->vec4f {
  let c=textureSampleLevel(t,s,metalUV(p,sourceMode),lod);
  return metalBorder(c,p,textureDimensions(t),sourceMode);
}
fn metalBias(t:texture_2d<f32>,s:sampler,p:vec2f,bias:f32)->vec4f {
  let c=textureSampleBias(t,s,metalUV(p,sourceMode),bias);
  return metalBorder(c,p,textureDimensions(t),sourceMode);
}
`;
