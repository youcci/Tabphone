from pathlib import Path
p=Path("app/metal-render.mjs")
s="import {depthAttachment,drawPipeline} from './metal-state.mjs';\n"+p.read_text()
a=s.index('    check(count>0')
b=s.index('    this.vertex=new Map()',a)
s=s[:a]+"""    check(count<=8&&v.byteLength===152+88*count&&!(flags&~7)&&u32(v,8)<=1&&
      [0,1,4].includes(u32(v,20)),'render attachments '+count+' flags '+flags);
    this.frontFace='cw';this.cullMode='none';this.stencilRef=0;
    this.depth=depthAttachment(v,cmd.objects);
    const target=count&&u64(v,152)?cmd.objects.get(u64(v,152)):this.depth?.texture;
    if(target&&flags&2)check(u32(v,12)===target.width&&u32(v,16)===target.height,'pass size');
    if(this.depth)check(target?.width===this.depth.texture.width&&target.height===this.depth.texture.height&&
      target.samples===this.depth.texture.samples,'depth dimensions');
    // Accepted shaders export color zero. Apply clear/store/resolve for
    // other, write-masked attachment slots in their own passes.
    const seen=new Set();
    this.colors=[];
    for(let i=0;i<count;i++){
      const p=152+88*i,id=u64(v,p);
      if(!id)continue;
      const t=cmd.objects.get(id),load=u32(v,p+48),store=u32(v,p+52);
      const resolveId=u64(v,p+8),resolve=cmd.objects.get(resolveId);
      check(t?.kind==='texture'&&!t.packed&&!t.aspect&&!t.volume&&!seen.has(t)&&load<=2&&store<=4&&
        [56,60,64,68,72,76,80].every(j=>!u32(v,p+j)),'attachment state '+i);
      seen.add(t);
      if(resolveId){
        check(t.samples===4&&resolve?.kind==='texture'&&resolve.samples===1&&resolve.format===t.format&&
          !resolve.volume&&!seen.has(resolve)&&t.width===resolve.width&&t.height===resolve.height,'resolve target');
        seen.add(resolve);
      }
      const clearValue=load===2?[16,24,32,40].map(j=>v.getFloat64(p+j,true)):[0,0,0,0];
      check(clearValue.every(Number.isFinite),'clear color');
      const color={view:t.handle.createView({mipLevelCount:1}),loadOp:load===1?'load':'clear',clearValue};
      if(load===1)sync(t,false);
      this.colors[i]={color,t,store,resolve};
      if(!i)this.color=color;
    }
"""+s[b:]
a=s.index('      case 4150:')
b=s.index('      case 4120:',a)
s=s[:a]+"""      case 4150:
        check(v.byteLength===8&&(!q(0)||obj(0)?.kind==='depthStencil'),'depth stencil state');
        this.ds=q(0)?obj(0):null;break;
      case 4147:
        check(v.byteLength===8&&u32(v,0)===u32(v,4),'stencil reference');
        this.stencilRef=u32(v,0);break;
      case 4144:{
        check(v.byteLength===16&&!u32(v,12),'depth bias');
        const [depthBias,depthBiasSlopeScale,depthBiasClamp]=[0,4,8].map(i=>v.getFloat32(i,true));
        check(Number.isInteger(depthBias)&&Math.abs(depthBias)<2**31&&Number.isFinite(depthBiasSlopeScale)&&
          Number.isFinite(depthBiasClamp),'depth bias range');
        this.bias={depthBias,depthBiasSlopeScale,depthBiasClamp};break;
      }
      case 4122:
        check(v.byteLength===8&&q(0)<3,'cull mode');
        this.cullMode=['none','front','back'][q(0)];break;
      case 4123:
        check(v.byteLength===8&&q(0)<2,'front face');
        this.frontFace=q(0)?'ccw':'cw';break;
      case 4124:check(v.byteLength===8&&!q(0),'wireframe');break;
      case 4127:case 4128:{
        const key=op===4127?'depthStoreOp':'stencilStoreOp';
        check(v.byteLength===8&&q(0)<=1&&this.depth?.item[key],'aspect store action');
        this.depth.item[key]=q(0)?'store':'discard';break;
      }
      case 4130:
        check(v.byteLength===16&&this.colors[q(1)]&&q(0)<=3,'color store action');
        this.colors[q(1)].store=q(0);break;
      case 4155:case 4156:{
        check(q(0)+q(1)<=31&&v.byteLength===16+16*q(1),'buffer range binding');
        const table=op===4155?this.vertex:this.fragment;
        for(let i=0;i<q(1);i++)table.set(q(0)+i,[q(2+2*i),q(3+2*i)]);
        break;
      }
      case 4160:
        check(q(0)+q(1)<=128&&v.byteLength===16+8*q(1),'texture range binding');
        for(let i=0;i<q(1);i++)this.textures.set(q(0)+i,obj(2+i));
        break;
"""+s[b:]
s=s.replace("    check(pipe?.format===this.target.format,'target format');","""    check(this.color&&pipe&&pipe.format===this.target.format&&pipe.samples===this.target.samples,'target format');
    const pipeline=drawPipeline(this);""")
s=s.replace("check(source?.kind==='texture'&&source!==t","check(source?.kind==='texture'&&!source.volume&&source.samples===1&&source!==t")
s=s.replace("source?.kind==='texture'&&!source.packed", "source?.kind==='texture'&&!source.packed&&!source.volume&&source.samples===1")
s=s.replace("layout:pipe.pipeline.getBindGroupLayout", "layout:pipeline.getBindGroupLayout")
s=s.replace("this.draws.push({pipe,bind,", "this.draws.push({pipe,pipeline,stencilRef:this.stencilRef,bind,")
s=s.replace("""    const begin=attachment=>this.encoder.beginRenderPass({colorAttachments:[attachment]});
    let pass=begin(this.prior?{...this.color,storeOp:'store'}:this.color);""","""    // An attachmentless, draw-free Metal encoder is an ordering point.
    // WebGPU disallows an empty pass. The command encoder already orders
    // all prior writes before subsequent reads, including fence operations.
    for(const entry of this.colors){
      if(!entry)continue;
      const {t,resolve,color,store}=entry;
      check(store<=3,'unset color store');
      color.storeOp=store&1?'store':'discard';
      if(store&2){
        check(resolve,'missing resolve attachment');
        color.resolveTarget=resolve.handle.createView({mipLevelCount:1});
      }
      if(color!==this.color&&(store&2||store===1&&color.loadOp==='clear')){
        this.encoder.beginRenderPass({colorAttachments:[color]}).end();
        if(store&1)this.sync(t,true);
        if(store&2)this.sync(resolve,true);
      }
    }
    if(!this.color&&!this.depth)return;
    const begin=attachment=>this.encoder.beginRenderPass({colorAttachments:attachment?[attachment]:[],
      depthStencilAttachment:this.depth?.item});
    check(!this.prior||!this.depth,'framebuffer fetch with depth');
    let pass=begin(this.prior?{...this.color,storeOp:'store'}:this.color);""")
s=s.replace('pass.setPipeline(d.pipe.pipeline);pass.setBindGroup(0,d.bind);','''pass.setPipeline(d.pipeline);pass.setBindGroup(0,d.bind);
      if(this.depth?.item.stencilLoadOp)pass.setStencilReference(d.stencilRef);''')
s=s.replace("if(this.color.storeOp==='store')this.sync(this.target,true);","if(this.color?.storeOp==='store')this.sync(this.target,true);\n    if(this.color?.resolveTarget)this.sync(this.colors[0].resolve,true);")
p.write_text(s)
