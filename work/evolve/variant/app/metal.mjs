// One short-lived worker per session. No compiled library, disk bytes or
// translated shader is persisted. Keep the existing renderer on any failure.
export function translateGlass(file,workerCode,wasm,signal){
  return new Promise((resolve,reject)=>{
    const url=URL.createObjectURL(new Blob([workerCode],{type:'text/javascript'}));
    let worker;
    try{worker=new Worker(url);}finally{URL.revokeObjectURL(url);}
    const stop=()=>finish(null);
    const timer=setTimeout(stop,15000);
    function finish(source){
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      worker.terminate();
      if(source)resolve(source);
      else reject(Error('Unsupported Metal library'));
    }
    signal.addEventListener('abort',stop,{once:true});
    worker.onmessage=({data})=>finish(data.source);
    worker.onerror=stop;
    if(signal.aborted)return stop();
    try{worker.postMessage({file,wasm},[wasm.buffer]);}catch{stop();}
  });
}

// Reconstructed GlassBackgroundUniforms, extension and EDR scale. Byte
// offsets match the checked Metal buffer layouts. One texel per display
// pixel for displacement, with distance and blur in logical points.
export function glassConstants(width,height){
  const values=new Float32Array(92);
  const write=(offset,...floats)=>values.set(floats,offset/4);
  const unit=Math.max(.8,width/390);
  write(0,unit/width,0,0,unit/height);
  write(16,18,1/9,5,1/5,-1,1,6,9,0.3,1/6,0,1/8);
  write(72,4,.25);
  const halves=new Uint16Array(values.buffer);
  for(const start of [80,104,128])for(let row=0;row<3;row++)halves[start/2+row*5]=0x3c00;
  write(160,1,1,1,1,0,2,5,10,0,6,.22,1);
  write(224,1,0,0,1);
  write(248,1,2,0,1,-.62,-.79,4,.5);
  write(292,6,0,0,1,0,1,0);
  write(320,.2,0,1,1,0);
  write(352,1);
  return values;
}

// The software guest doesn't supply Metal attachments. Bind its backdrop
// and synthesize the distance field and outward gradient analytically.
// The separable backdrop has one filtered level, hence LOD clamps to 0.
const bindings=`
@group(0) @binding(8) var<uniform> metalData: array<vec4u,23>;
fn airSource(uv:vec2f,lod:f32)->vec4f {
  let coord=(uv*g.screen.xy-vec2f(0,g.screen.z))/size();
  return textureSampleLevel(backdrop,linearFilter,coord,lod);
}
fn airSdf(uv:vec2f,i:u32)->vec4f {
  let b=g.plates[i];
  let extent=b.rect.zw*.5;
  let d=uv*g.screen.xy-b.rect.xy-extent;
  let r=min(extent.x,extent.y);
  let e=b.curve.x;
  let q=max((abs(d)-extent+r)/r,vec2f(0));
  let power=pow(q,vec2f(e));
  let depth=r*(1.0-pow(power.x+power.y,1.0/e))/max(.8,g.screen.x/390.0);
  let grad=pow(q,vec2f(e-1.0))*sign(d);
  return vec4f(-depth,grad/max(0.00001,length(grad)),1.0);
}
`;
const translated=`
  let uv=p/g.screen.xy;
  let metalColor=airGlass(v.pos,uv,uv,v.index,footprint);
  if(metalColor.a>0.001 && all(abs(metalColor.rgb)<vec3f(16))){
    sheet=vivid(metalColor.rgb/metalColor.a,1.25);
  }
`;

async function variant(device,layout,shader,source){
  if(!source)return null;
  const code=shader.replace('// AIR background',translated)
    .replace('// AIR derivative','let footprint=fwidth(airSdf(p/g.screen.xy,min(23u,v.index)).x);')+bindings+source;
  let built,errors;
  device.pushErrorScope('validation');
  try{
    const module=device.createShaderModule({label:'QuartzCore glass background',code});
    built=Promise.all(['rgba8unorm','bgra8unorm'].map(format=>device.createRenderPipelineAsync({
      label:'Translated glass',layout,vertex:{module,entryPoint:'vertex'},
      fragment:{module,entryPoint:'shade',targets:[{format}]}
    })));
  }finally{errors=device.popErrorScope();}
  const [[rgba,bgra],failure]=await Promise.all([built,errors]);
  if(failure)throw Error('WebGPU rejected the Metal shader');
  return {rgba8unorm:rgba,bgra8unorm:bgra};
}

export async function makeMetalPipelines(device,shader,sources){
  // Identical resource ABI, so switching functions at draw time only
  // changes the pipeline. An unsupported variant cannot disable the rest.
  const visibility=GPUShaderStage.FRAGMENT;
  const group=device.createBindGroupLayout({entries:[
    {binding:0,visibility,buffer:{}},{binding:1,visibility,texture:{}},
    {binding:2,visibility,sampler:{}},{binding:3,visibility,texture:{}},
    {binding:5,visibility,texture:{viewDimension:'2d-array'}},{binding:8,visibility,buffer:{}}
  ]});
  const layout=device.createPipelineLayout({bindGroupLayouts:[group]});
  const functions=await Promise.all(Array.from({length:4},(_,i)=>
    variant(device,layout,shader,sources[i]).catch(()=>null)));
  const first=functions.findIndex(Boolean);
  if(first<0)throw Error('No compatible QuartzCore shader');
  return {group,functions,first};
}
