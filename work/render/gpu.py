from pathlib import Path
src=Path('Vetro/web/node/blend.mjs')
s=Path('render/blend.mjs').read_text().replace('vImage operation','image operation').replace('a packed source pair','packed samples')
s=s.replace('export function makeSlot()', '''// Slots carry output words. PACK returns two halves per word and
// SAMPLE consumes four source pixels plus a pair of fractions per word.
export const OVER=0,EXPAND=1,SAMPLE=2,PACK=3,MASK=4;
export function sizes(op,n){
  if(!Number.isInteger(n)||n<1||n>MAX_PIXELS)return;
  switch(op){
    case OVER: case PACK:return {input:n*8,output:n*4};
    case EXPAND:return {input:n*2,output:n*4};
    case SAMPLE: case MASK:if(n<=4096)return {input:n*20,output:n*4};
  }
}
export function makeSlot()''')
a=s.index('  return (ptr,pixels')
b=s.index('    Atomics.store(control,1,pixels);',a)
s=s[:a]+'''  return (ptr,pixels,op=OVER)=>{
    const dims=sizes(op,pixels);
    if(!dims||Atomics.load(control,0)===OFF)return 0;
    const start=performance.now();
    const bytes=dims.output;
    const input=new Uint8Array(memory().buffer,ptr>>>0,Math.max(dims.input,bytes));
    const pair=new Uint8Array(slot,CONTROL,input.length);
    pair.set(input.subarray(0,dims.input));
    if(dims.input%4)pair.fill(0,dims.input,dims.input+2);
    Atomics.store(control,2,op);
'''+s[b:]
src.write_text(s)
src=Path('app/blend.mjs')
s=Path('render/prior/blend.mjs').read_text().replace('DONE,MAX_PIXELS','DONE,sizes,MASK,SAMPLE')
s=s.replace('}`;', '''}

// QuartzCore applies SQRDMULH vertically, then horizontally. A single
// bilinear texture fetch would round only once and has different ties.
fn channels(p:u32)->vec4i{
  return vec4i((vec4u(p)>>vec4u(0,8,16,24)) & vec4u(255));
}
fn lerp8(a:vec4i,b:vec4i,w:i32)->vec4i{
  return a+(((b-a)*w+vec4i(128))>>vec4u(8));
}
@compute @workgroup_size(128)
fn resample(@builtin(global_invocation_id) id: vec3u) {
  if(id.x>=arrayLength(&dst)){return;}
  let j=id.x*5u;
  let frac=pair[j+4u];
  let fy=i32(frac>>8u);
  let l=lerp8(channels(pair[j]),channels(pair[j+2u]),fy);
  let r=lerp8(channels(pair[j+1u]),channels(pair[j+3u]),fy);
  let out=vec4u(lerp8(l,r,i32(frac&255u)));
  dst[id.x]=out.x|(out.y<<8u)|(out.z<<16u)|(out.w<<24u);
}

// Only finite f32 inputs in the finite half range reach this kernel.
// Round once to nearest, ties to even, including at the subnormal boundary.
fn halfBits(v:u32)->u32{
  let sign=(v>>16u)&32768u;
  let x=v&0x7fffffffu;
  let e=x>>23u;
  if(e<102u){return sign;}
  if(e>112u){return sign|((x-0x38000000u+4095u+((x>>13u)&1u))>>13u);}
  let m=(x&0x7fffffu)|0x800000u;
  let k=126u-e;
  return sign|((m+((1u<<(k-1u))-1u)+((m>>k)&1u))>>k);
}
@compute @workgroup_size(128)
fn compress(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&dst)){return;}
  let i=id.x*2u;
  dst[id.x]=halfBits(pair[i])|(halfBits(pair[i+1u])<<16u);
}`;''')
s=s.replace("label:'vImage source over'", "label:'QuartzCore and vImage'").replace("['over','expand']", "['over','expand','resample','compress']")
s=s.replace("      if(n<1||n>MAX_PIXELS)throw Error('Invalid vImage extent');\n",'')
s=s.replace('      const pair=new Uint8Array(slot,CONTROL,op?4*n:8*n);\n      await this.run(c,pair,n,op);', '''      const dims=sizes(op,n);
      if(!dims)throw Error('Invalid graphics job');
      const pair=new Uint8Array(slot,CONTROL,Math.max(dims.input,dims.output));
      await this.run(c,pair,n,op,Math.ceil(dims.input/4)*4);''')
s=s.replace('async run(c,pair,n,op){\n    const pipeline=this.pipelines[op];\n    const srcSize=op?4*Math.ceil(n/2):8*n;', 'async run(c,pair,n,op,srcSize){\n    const pipeline=this.pipelines[op===MASK?SAMPLE:op];')
s=s.replace('if(!c.capacity||c.capacity<bytes){','const need=Math.max(bytes,srcSize/2);\n      if(!c.capacity||c.capacity<need){').replace('2**Math.ceil(Math.log2(bytes))','2**Math.ceil(Math.log2(need))')
src.write_text(s)
p=Path('app/display.mjs')
s=Path('render/prior/display.mjs').read_text()
a=s.index('    let blends=0')
b=s.index('    await this.blends.start()',a)
s=s[:a]+'''    const counters=['blends','expansions','resamples','packs','masks'];
    const totals=counters.map(()=>0);
    let pixels=0;
    this.blends=new BlendQueue(this.device,slots,(n,ms,op)=>{
      c.dataset[counters[op]]=++totals[op];
      c.dataset.processedPixels=pixels+=op===3?n*2:n;
    });
'''+s[b:]
p.write_text(s)
p=Path('app/ui.js')
s=Path('render/prior/ui.js').read_text().replace("'blends','expansions','processedPixels'","'blends','expansions','resamples','packs','masks','processedPixels'")
p.write_text(s)
