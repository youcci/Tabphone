// SPDX-License-Identifier: AGPL-3.0-only
// Guard the integration against changes to the common Metal bridge.
// All other shader profiles keep their original binding and state checks.
export function extendRenderBox(contents,render){
  const once=(a,b)=>{
    if(contents.split(a).length!==2)throw Error('Review RenderBox adapter at '+a);
    contents=contents.replace(a,b);
  };
  if(!render){
    contents="import {pair as rbPair,stages as rbStages,primitiveMode,link as rbLink,wrapFloat32Blend} from '../unkernel-lab/renderbox/bindings.mjs';\n"+contents;
    // Averaging LOD has no observable effect with one mip level
    // and identical minification and magnification filters.
    once('!(u32(v,68)&~5)&&cmp<=7',`!(u32(v,68)&~7)&&(cmp===0||(cmp<=7&&!(u32(v,68)&2)))&&
    (!(u32(v,68)&2)||!u32(v,32)&&u32(v,24)===u32(v,28))`);
    // Keep an explicit cubic sampler marker. Only RenderBox image programs
    // implementing the full reconstruction may consume it.
    once('const minFilter=filter[u32(v,24)],magFilter=filter[u32(v,28)],mips=u32(v,32);',
      `const cubic=u32(v,24)===2&&u32(v,28)===2;
  if(cubic)check(u32(v,68)===3&&maxAnisotropy===1&&![32,36,40,44,48].some(i=>u32(v,i)),'cubic sampler modes');
  const minFilter=cubic?'linear':filter[u32(v,24)],magFilter=cubic?'linear':filter[u32(v,28)],mips=u32(v,32);`);
    once("cmd.objects.set(id,{kind:'sampler',state,normalized,mips,descriptor,addressFlags:flags,size:0});",
      `cmd.objects.set(id,{kind:'sampler',normalized,mips,descriptor,addressFlags:flags,size:0,
    cubicState:cubic?state:null,get state(){if(cubic)throw Error('Cubic sampler outside RenderBox');return state;}});`);
    // A vertex-only Metal draw must explicitly disable all color writes.
    // Preserve the usual string bounds checks for every other program.
    once('const vs=str(40),fs=str(48),','const vs=str(40),fs=vs==="path_edges_vertex"&&!u32(v,52)?"vertex_only":str(48),');
    once('const material=materialProfile(vs,fs);','const rb=rbPair(vs,fs);\n    const material=materialProfile(vs,fs);');
    once('if(!path&&!material','if(!rb&&!path&&!material');
    once('const slot=(path||fixed)', `const slot=rb?
      ([162,165,173,182,184,186,188,190].includes(rb)?1:[167,168,170,171,176,180].includes(rb)&&u32(v,100)>=3&&u32(v,240)?2:0):(path||fixed)`);
    once('const valid=integer?',`if(rb){
      check(u32(v,100)>slot && u32(v,96)===1,'RenderBox attachments');
      if(rb===187)check(!u32(v,52)&&u32(v,48)>=496&&u32(v,48)<=bytes.length&&!u32(v,76)&&
        u32(v,100)===3&&u32(v,104)===260&&u32(v,108)===260&&target===115&&u32(v,168)===105&&
        u32(v,208)===115&&![132,160,172,200,212,240].some(i=>u32(v,i)),'RenderBox vertex-only state');
      check(!u32(v,452)&&u32(v,460)===(rb===178||rb===182?1:0),'unverified RenderBox linked stage');
      if(rb===178||rb===180||rb===182)check(u32(v,128)===(rb===178?550:rb===180&&!slot?80:115),'RenderBox effect format');
      if(rb===188)check(u32(v,128)===115&&u32(v,172)===1&&u32(v,176)===1&&u32(v,180)===1&&!u32(v,184),'RenderBox path winding');
      if(rb===190)check(u32(v,172)===1&&u32(v,176)===1&&u32(v,180)===1&&u32(v,184)===4&&u32(v,188)===1&&u32(v,192)===1&&u32(v,196)===4,'RenderBox path distance blend');
      if(rb===167)check((target===115||target===80||target===542)&&u32(v,100)>1&&u32(v,168)===105&&!u32(v,172)&&u32(v,200)===4,'RenderBox mask resolve');
      if(rb===185){
        const blend=u32(v,132)?5:0;
        const matches=(at,values)=>values.every((n,i)=>u32(v,at+4*i)===n);
        const spillLayerFmt=target===542?80:target;
        check(u32(v,100)===3&&matches(128,[target,+!!blend,1,blend,0,1,blend,0,15])&&
          matches(168,[105,0,1,0,0,1,0,0,0])&&matches(208,[spillLayerFmt,0,1,0,0,1,0,0,15]),'RenderBox spill attachments');
      }
      if(rb===192)check(u32(v,100)===3&&u32(v,128)===80&&!u32(v,160)&&!u32(v,200)&&!u32(v,240),'RenderBox resolve color attachments');
      if(slot===1)check(u32(v,200)===([162,188,190].includes(rb)?4:rb===165?12:8),'RenderBox coverage blending');
    }
    const valid=rb===192?target===80:rb===171?[10,80,90,115,542,552,554].includes(target):rb===176?[80,115,542,554].includes(target):[167,168,170,180,185].includes(rb)?target===80||target===115||target===542:rb===164?target===65||target===550||target===115:rb===166?target===65||target===80||target===25:rb&&slot?target===105:integer?`);
    once('check(i===slot||!u32(v,160+40*i)','check(i===slot||rb===167&&i===1||rb===185&&i===2||!u32(v,160+40*i)');
    once('const code=((fixed||blur||maps===78)?fragmentSampling:\'\')+prelude+vert.code+frag.code;',
      'let code=((fixed||blur||maps===78)?fragmentSampling:\'\')+prelude+vert.code+frag.code;');
    once('const key=JSON.stringify([buffers,color,samples,flags,depthFormat])+code;',
      `const rbEmulateF32=!!(rb&&slot===1&&!cmd.gpu.features.has('float32-blendable')&&color.blend);
    const rbF32Blend=rbEmulateF32?{blend:color.blend,writeMask:color.writeMask}:null;
    if(rbEmulateF32){code=wrapFloat32Blend(code,rbF32Blend);color.blend=undefined;color.writeMask=15;}
    const targets=rb===192?[{format:'r8unorm',writeMask:15}]:rb===185?[color,{format:target===542?'bgra8unorm':format,writeMask:15}]:rb===167?[color,{format:'rg32float',writeMask:2}]:[color];
    const key=JSON.stringify([buffers,targets,samples,flags,rb===192?null:depthFormat,rbEmulateF32])+code;`);
    once("if(depthFormat)descriptor.depthStencil=","if(depthFormat&&rb!==192)descriptor.depthStencil=");
    once("entryPoint:'fs',targets:[color]","entryPoint:'fs',targets");
    once('check((fixed||siri===72','check((rb||fixed||siri===72');
    once('const count=maps>=160?','const count=rb?0:maps>=160?');
    once('check((siri||u32(v,84)>0)','check((rb||siri||u32(v,84)>0)');
    once('if(path){vertexProfile=141;', 'if(rb){[vertexProfile,fragmentProfile]=rbStages(rb);}else if(path){vertexProfile=141;');
    once('const frag=compile(api,cmd.objects.get(u64(v,32)),fragmentProfile,params(72));',
      `const fsLibrary=cmd.objects.get(u64(v,32));
    const frag=rb===187?{resources:0,textured:false,code:''}:
      compile(api,rb===178||rb===182?rbLink(rb,cmd,v,str,fsLibrary):fsLibrary,fragmentProfile,params(72));`);
    once("const prelude=vector?vector.prelude:path?'':","const prelude=rb===164||rb>=170&&rb!==190&&rb!==192?'enable f16;':rb?'':vector?vector.prelude:path?'':");
    once('const readMask=!!',`const rbMode=rb>=171&&rb<=176||rb===184||rb===186?primitiveMode(rb,target,v,vertexParams,params(72)):rb===167||rb===185?u32(view(params(72)),12):rb===164||rb===170?u32(view(params(72)),8):0;
    if(rb===164)check(target===(rbMode===655391||rbMode===65567?115:rbMode===589855||rbMode===31?550:65),'RenderBox field format');
    if(rb===166)check(target===(u32(view(params(72)),8)===33816606?65:u32(view(params(72)),16)===63513?25:80),'RenderBox blur format');
    if([167,168,170,185].includes(rb))check(target===(u32(view(params(72)),16)===63603?115:u32(view(params(72)),16)===64030?542:80),'RenderBox color format');
    if(rb===185)check(!!u32(v,132)===[131072,147456].includes(rbMode),'RenderBox spill blend');
    if(rb===167||rb===168)check(slot===(u32(view(params(72)),12)===163840?2:0),'RenderBox resolve slot');
    if(rb===170||rb===180)check(slot===(u32(view(params(72)),12)===32768?2:0)&&(!slot||target===115&&!u32(v,212)&&u32(v,240)===15),'RenderBox filter slot');
    const readMask=!!(rb&&slot===1&&!cmd.gpu.features.has('float32-blendable')&&color.blend)||rb===165||rb===167||rb===174&&rbMode!==18629||rb===171&&[147456,1654784].includes(u32(view(params(72)),12))||[58720390,58720326,6291484,147456,61870342].includes(rbMode)||!!`);
    once('const fetchColor=luma||','const fetchColor=rb===170||rb===180||rb===192||[31,69,65567,393247,655391,58720326,76546119,68157511,2818048,2883584].includes(rbMode)||luma||');
    once("label:maps?'Guest VectorKit'", "label:rb?'Guest RenderBox':maps?'Guest VectorKit'");
    once('luma,siri,maps,vector,spline,blur,brim','luma,siri,rb,rbMode,rbEmulateF32,maps,vector,spline,blur,brim');
    once('descriptor,depthFormat,samples,variants:','descriptor,depthFormat:rb===192?null:depthFormat,samples,variants:');
  }else{
    contents="import {bind as rbBind} from '../unkernel-lab/renderbox/bindings.mjs';\n"+contents;
    once('const glass=!pipe.path', 'const glass=!pipe.rb&&!pipe.path');
    once('const pipeline=drawPipeline(this,primitive,index);\n    const glass=!pipe.rb&&!pipe.path', 'const pipeline=drawPipeline(pipe.rb===192?{...this,depth:null}:this,primitive,index);\n    const glass=!pipe.rb&&!pipe.path');
    once('const size=pipe.vector?pipe.vector.size:', 'const size=pipe.rb>=171&&pipe.rb<187&&pipe.rb!==185?512:pipe.rb?192:pipe.vector?pipe.vector.size:');
    once('if(!pipe.siri&&!pipe.maps)copy(', 'if(!pipe.rb&&!pipe.siri&&!pipe.maps)copy(');
    once('if(pipe.path){\n      check(!this.depth',`if(pipe.rb){
      rbBind(this,pipe,entries,copy,uniforms,instances,firstInstance,sampledView,uOff);
    }else if(pipe.path){
      check(!this.depth`);
    // The path writes only the G channel of slot 1. Keep depth/stencil
    // continuous over the pass split and preserve the primary color.
    // A color resolve reads the prior mask, draws to both targets and then
    // returns to a single target. Each primitive sees earlier mask resets.
    // Both the primary color and the temporary layer can be framebuffer
    // inputs of one draw. Keep the source subresource beside its snapshot
    // and allocate a different scratch texture per simultaneous input.
    once('if(slot!==(pipe.slot||0)){','if(slot!==(pipe.slot||0)&&pipe.rb!==167&&!(pipe.rb===185&&slot===2)){');
    once("const key=t.format+'/'+t.width+'/'+t.height;", "const key=(snapshot?.length||0)+'/'+t.format+'/'+t.width+'/'+t.height;");
    once('snapshot=pool.get(key);','const frame=pool.get(key);(snapshot??=[]).push({entry,frame});');
    once('resource:defaultTextureView(snapshot)', 'resource:defaultTextureView(frame)');
    once('if(pipe.fetchColor||pipe.luma)fetch(0,3);','if(pipe.fetchColor||pipe.luma)fetch(pipe.rb===180||pipe.rb===170?pipe.slot:0,3);');
    once('if(pipe.readMask)fetch(1,8);','if(pipe.readMask)fetch(1,8);if(pipe.rb===185)fetch(2,9);');
    once('const n=multisampled?1:d.plan.total;', 'const n=multisampled||d.pipe?.rb===192?1:d.plan.total*d.snapshot.length;');
    once('d.pipe.readMask&&this.colors[1]===entry','d.pipe.readMask&&this.colors[1]===entry||d.pipe.rb===185&&this.colors[2]===entry');
    once('this.draws.push({pipe,pipeline,snapshot,plan,barrier:this.barrier,', 'this.draws.push({pipe,pipeline,snapshot,plan,rbResolveDst:pipe.rb===192?this.textures.get(0):null,barrier:this.barrier,');
    once('if(d.snapshot&&!d.pipe.slot)splits+=d.plan.total;',
      'if(d.pipe.rb===192)splits++; else if(d.snapshot&&(!d.pipe.slot||d.pipe.rb===167))splits+=d.plan.total+([167,185].includes(d.pipe.rb)?1:0);');
    once('const auxiliary=d.pipe.slot?', 'const auxiliary=d.pipe.slot&&d.pipe.rb!==167?');
    once('colorAttachments:color?[color]:[]',`colorAttachments:extra?[color,{...this.colors[extra].color,
          loadOp:'load',storeOp:'store'}]:color?[color]:[]`);
    once('if(d.snapshot){\n          const {t,slice}=auxiliary||this.colors[0];',
      'if(d.snapshot)for(const {entry:{t,slice},frame} of d.snapshot){');
    once('{texture:d.snapshot,origin:', '{texture:frame,origin:');
    once('}else{splits--;setPass(begin(true));}', '}else{splits--;setPass(begin(true,this.colors[d.pipe.slot||0].color,d.pipe.rb===167?1:d.pipe.rb===185?2:0));}');
    once('if(auxiliary.store&1)this.sync(auxiliary.t,true);',`if(auxiliary.store&1)this.sync(auxiliary.t,true);
        splits--;setPass(begin(true));
      }else if(d.pipe.rb===167||d.pipe.rb===185){
        pass.end();
        if((d.pipe.slot===2||d.pipe.rb===185)&&(this.colors[2].store&1))this.sync(this.colors[2].t,true);
        if(d.pipe.rb===167&&(this.colors[1].store&1))this.sync(this.colors[1].t,true);`);
    once('const begin=reload=>{\n      const color=this.color&&{...this.color};',
      'const begin=(reload,target=this.color,extra=0)=>{\n      const color=target&&{...target};');
    once('if(!auxiliary&&!d.snapshot){draw(0,d.count);continue;}', `if(d.pipe.rb===192){
        pass.end();
        for(const {entry:{t,slice},frame} of d.snapshot){
          const [x,y,w,h]=d.scissor||[0,0,t.width,t.height];
          if(w&&h)this.encoder.copyTextureToTexture({texture:t.handle,mipLevel:t.baseMip||0,origin:[x,y,(t.baseSlice||0)+slice]},
            {texture:frame,origin:[x,y,0]},[w,h]);
        }
        const dst=d.rbResolveDst;
        const rpass=this.encoder.beginRenderPass({colorAttachments:[{view:gpuView(dst,0,1),loadOp:'load',storeOp:'store'}]});
        rpass.setViewport(0,0,dst.width,dst.height,0,1);
        if(d.scissor){
          const sx=Math.max(0,Math.min(dst.width,d.scissor[0]*3)),sy=Math.max(0,Math.min(dst.height,d.scissor[1]));
          const sw=Math.max(0,Math.min(d.scissor[2]*3,dst.width-sx)),sh=Math.max(0,Math.min(d.scissor[3],dst.height-sy));
          rpass.setScissorRect(sx,sy,sw,sh);
        }
        rpass.setPipeline(d.pipeline);
        rpass.setBindGroup(0,d.bind);
        rpass.draw(d.count,d.instances,d.start,d.firstInstance);
        rpass.end();
        this.sync(dst,true);
        splits--;setPass(begin(true));
        continue;
      }
      if(!auxiliary&&!d.snapshot){draw(0,d.count);continue;}`);
    once('some(d=>d.snapshot)','some(d=>d.snapshot&&!d.pipe.rbEmulateF32&&![165,167,170,180,185,192].includes(d.pipe.rb)&&![31,69,65567,393247,655391,58720326,76546119,68157511].includes(d.pipe.rbMode))');
    once("if(auxiliary)check(!this.depth&&!queries,'auxiliary state');",`if(auxiliary)check(!queries&&(!this.depth||[162,165,168,170,171,173,176,180,182,184,186,188,190].includes(d.pipe.rb)&&
        auxiliary.t.width===this.target.width&&auxiliary.t.height===this.target.height),'auxiliary state');`);
    once("setPass(this.encoder.beginRenderPass({colorAttachments:[{...auxiliary.color,loadOp:'load',storeOp:'store'}]}));",
      'setPass(begin(true,auxiliary.color));');
  }
  return contents;
}
