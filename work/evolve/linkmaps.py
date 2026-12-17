from pathlib import Path
p=Path("app/metal-pipeline.mjs")
s="""import {mapProfile,mapPrelude} from './metal-maps.mjs';
"""+p.read_text()
s=s.replace("0-9._ +","0-9.:_ +").replace("const siri=siriProfile","const maps=mapProfile(vs,fs);\n    const siri=siriProfile").replace('if(!siri&&!luma','if(!maps&&!siri&&!luma').replace('(fixed||siri===72)','(fixed||siri===72||maps===76&&p===64)').replace('const count=siri?0:fixed','const count=siri?0:maps?(maps===78?2:1):fixed')
s=s.replace('const vert=compile','''const vertexParams=params(64);
    // Grid's function constant 1 enables the additional tile buffer.
    if(maps===76)check(vertexParams.length===40&&u32(view(vertexParams),0)===1&&
      u32(view(vertexParams),4)===53&&vertexParams[8]<=1,'grid specialization');
    const spline=maps===76&&!!vertexParams[8];
    const vert=compile''').replace('siri|| (luma?11:fixed?9:4),params(64)','maps||siri||(luma?11:fixed?9:4),vertexParams').replace('siri?siri+1:luma','maps?maps+1:siri?siri+1:luma').replace('label:siri?', "label:maps?'Guest VectorKit':siri?").replace('code:(siri?', 'code:(maps?mapPrelude(maps):siri?').replace('fixed,textured,luma,siri,','fixed,textured,luma,siri,maps,spline,')
p.write_text(s)
p=Path("app/metal-render.mjs")
s="""import {mapBindings} from './metal-maps.mjs';
"""+p.read_text()
s=s.replace("if(!pipe.siri&&!pipe.fixed","if(!pipe.maps&&!pipe.siri&&!pipe.fixed").replace('const size=pipe.siri?512:464;', 'const size=pipe.maps===78?0:pipe.maps===76?736:pipe.maps===74?64:pipe.siri?512:464;').replace('const uniforms=gpu.createBuffer','const uniforms=size&&gpu.createBuffer').replace('    this.scratch.push(uniforms);','    if(size)this.scratch.push(uniforms);').replace('if(!pipe.siri)copy','if(!pipe.siri&&!pipe.maps)copy').replace('const entries=[{binding:0,resource:{buffer:uniforms}}];\n    if(pipe.siri){','''const entries=size?[{binding:0,resource:{buffer:uniforms}}]:[];
    if(pipe.maps){
      mapBindings(this,pipe,entries,copy);
    }else if(pipe.siri){''')
p.write_text(s)
p=Path('app/quartz-library.mjs')
s=p.read_text().replace('export const siriLibrary',"""const vector=['root','System','Library','PrivateFrameworks','VectorKit.framework'];
export const vectorLibrary=file=>library(file,[...vector,'default.metallib']);
export const alloyLibrary=file=>library(file,[...vector,'metal_libraries','AlloyCommonLibrary.metallib']);
export const siriLibrary""")
p.write_text(s)
