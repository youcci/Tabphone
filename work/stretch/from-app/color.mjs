// RenderBox 4x4 color transform plus bias on RGBA half pixels. ARM FMLA
// rounds after each fused step. WGSL's fma may round the product early,
// so align the integer significands and round directly to binary16.
// Input holds 5 vectors followed by pixels. Output has a trailing status
// word per pixel. An intermediate overflow rejects the entire tile.
export const colorShader=`
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;

fn halves(index:u32)->vec4u {
  let bits=vec2u(src[index],src[index+1u]);
  return (bits.xxyy >> vec4u(0,16,0,16)) & vec4u(65535);
}
fn significand(h:u32)->u32 {
  return (h&1023u) | select(0u,1024u,(h&31744u)!=0u);
}
fn exponent(h:u32)->i32 {
  return max(1,i32((h>>10u)&31u))-25;
}
// Normalize at bit 28 with room for addition and sign. Shift toward
// the larger term, keeping a sticky low bit for all discarded bits.
fn alignTerm(m:u32, top:u32, delta:i32, negative:bool)->i32 {
  let normalized=m << ((28u-top)&31u);
  let shift=u32(min(30,delta));
  let lost=(normalized & ((1u<<shift)-1u))!=0u;
  let v=i32((normalized>>shift)|select(0u,1u,lost));
  return select(v,-v,negative);
}
// Low 16 bits are the result. The upper bits carry FPSR or a retry.
fn fused(a:u32,b:u32,c:u32)->u32 {
  let product=significand(a)*significand(b);
  let add=significand(c);
  let negative=((a^b)&32768u)!=0u;
  if(product==0u){
    if(add!=0u){return c;}
    return select(0u,c,negative);
  }
  let p=31u-countLeadingZeros(product);
  let q=31u-countLeadingZeros(max(1u,add));
  let pe=i32(p)+exponent(a)+exponent(b);
  let qe=select(-64,i32(q)+exponent(c),add!=0u);
  let hi=max(pe,qe);
  let sum=alignTerm(product,p,hi-pe,negative)+alignTerm(add,q,hi-qe,c>=32768u);
  if(sum==0){return 0u;}
  let sign=select(0u,32768u,sum<0);
  let mag=u32(abs(sum));
  let top=i32(31u-countLeadingZeros(mag));
  let e=hi+top-28;
  // Normal: keep 11 bits. Subnormal: one output unit is 2^-24.
  let distance=max(top-10,4-hi);
  var mantissa=mag<<u32(clamp(-distance,0,30));
  var flags=0u;
  if(distance>0){
    let shift=u32(min(31,distance));
    let rem=mag&((1u<<shift)-1u);
    let half=1u<<(shift-1u);
    let base=mag>>shift;
    mantissa=base+select(0u,1u,rem>half||(rem==half&&(base&1u)!=0u));
    if(rem!=0u){flags=select(16u,24u,e< -14);}
  }
  let bits=(u32(max(0,e+14))<<10u)+mantissa;
  if(bits>=31744u){return 0x80000000u;}
  return sign|bits|(flags<<16u);
}

@compute @workgroup_size(128)
fn matrix(@builtin(global_invocation_id) id:vec3u) {
  let n=arrayLength(&dst)/3u;
  if(id.x>=n){return;}
  let input=halves(10u+id.x*2u);
  var color=halves(8u);
  var flags=0u;
  for(var k=0u;k<4u;k++){
    let weights=halves(2u*k);
    for(var i=0u;i<4u;i++){
      let v=fused(weights[i],input[k],color[i]);
      flags|=v>>16u;
      color[i]=v&65535u;
    }
  }
  dst[2u*id.x]=color.x|(color.y<<16u);
  dst[2u*id.x+1u]=color.z|(color.w<<16u);
  dst[2u*n+id.x]=flags;
}`;
