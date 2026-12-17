p='app/metal-pipeline.mjs'
s=open(p).read()
i=s.index('export function compile(api')
s=s[:i]+'''// Keep successful immutable translations local to this compiler/device.
// Limit both the number of GPU objects and the size of retained strings.
class Recent {
  entries=new Map();
  units=0;
  get(key){
    const value=this.entries.get(key);
    if(value){
      this.entries.delete(key);
      this.entries.set(key,value);
      return value.result;
    }
  }
  put(key,result,units=key.length){
    if(units>524288||this.entries.has(key))return;
    this.entries.set(key,{result,units});
    this.units+=units;
    while(this.entries.size>192||this.units>4*1024*1024){
      const oldest=this.entries.keys().next().value;
      this.units-=this.entries.get(oldest).units;
      this.entries.delete(oldest);
    }
  }
}
const stages=new WeakMap(),libraries=new WeakMap(),pipelines=new WeakMap();
let nextLibrary=0;
function recent(table,owner){
  let cache=table.get(owner);
  if(!cache)table.set(owner,cache=new Recent());
  return cache;
}
''' +s[i:]
s=s.replace("""  lib.entries??=new Map();
  if(!specialized&&lib.entries.has(profile))return lib.entries.get(profile);""","""  // A library is immutable after its final upload. An ID can be reused
  // by a different client or a later library, so key by object identity.
  if(!libraries.has(lib))libraries.set(lib,++nextLibrary);
  const cache=recent(stages,api);
  const key=constants.length<=8192?
    libraries.get(lib)+'/'+profile+'/'+String.fromCharCode(...constants):null;
  const hit=key&&cache.get(key);
  if(hit)return hit;""").replace("if(!specialized)lib.entries.set(profile,stage);","if(key)cache.put(key,stage,key.length+code.length);")
a=s.index("    gpu.pushErrorScope('validation');",s.index('export async function pipeline'))
b=s.index('    cmd.objects.set(id',a)
c=s.index('      const prelude=',a)
d=s.index('      const module=',c)
e=s.index("      descriptor={layout:",d)
f=s.index("      ready=gpu",e)
g=s.index("    const [handle,failure]",f)
h=s.index("    check(!failure",g)
def unindent(st):return '\n'.join(line[2:] for line in st.split('\n'))
def indent(st):return ''.join('  '+line for line in st.splitlines(True))
s=s[:a]+unindent(s[c:d])+"""    const code=((fixed||blur||maps===78)?fragmentSampling:'')+prelude+vert.code+frag.code;
    const cache=recent(pipelines,gpu);
    // Include all dynamic descriptor fields, even when shader text is
    // identical. Bind groups, resources and dynamic raster state stay local.
    const key=JSON.stringify([buffers,color,samples,flags,depthFormat])+code;
    let baked=cache.get(key);
    if(!baked){
      gpu.pushErrorScope('validation');
      let ready,error,descriptor;
      try{
        const module=gpu.createShaderModule({
          label:maps?'Guest VectorKit':siri?'Guest SiriUICore':'Guest QuartzCore',code});
"""+indent(s[e:b])+"""      baked={handle,descriptor};
      cache.put(key,baked);
    }
    const {handle,descriptor}=baked;
"""+s[b:]
open(p,'w').write(s)
