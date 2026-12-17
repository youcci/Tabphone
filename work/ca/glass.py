from pathlib import Path
p=Path('app/backdrop.mjs')
s=Path('ca/prev/app/backdrop.mjs').read_text().replace("export class Backdrop {","""export class Backdrop {
  get pending(){return this.pull;}
  set pending(value){
    this.pull?.filtered?.destroy();
    this.pull=value;
  }""")
s=s.replace("    p.confirmed=true;","""    p.confirmed=true;
    // The full-screen prefilter has no holes. On local changes use
    // the masked field instead of carrying stale content through.
    p.matched=same>=seen*.995&&changed.every(n=>n<6);""")
s=s.replace("    let count=0,fresh=0;","    let count=0,fresh=0,disagree=0;")
s=s.replace("          if(live)fresh++;","""          if(live){
            fresh++;
            if(original&&this.pending.filtered){
              const prev=this.pending.grid[i];
              for(let bit=0;bit<=16;bit+=8){
                if(Math.abs((cell>>>bit&255)-(prev>>>bit&255))>3){disagree++;break;}
              }
            }
          }""")
s=s.replace('    if(!count){','    if(original&&disagree>fresh*.025)this.pending.matched=false;\n    if(!count){')
p.write_text(s)
p=Path('app/glass.mjs')
s=Path('ca/prev/app/glass.mjs').read_text()
s="import {MaterialPass,materialShader} from './material-pass.mjs';\n"+s
s=s.replace('  let bend=normal*(min(r*.6,26.0*unit)*bevel);', '''  let edgeLight=dot(normal,normalize(vec2f(-.62,-.79)));
  let glint=pow(abs(edgeLight),5.0);
  let profile=i32(plate.curve.w);
  var optics=vec4f(min(r*.6/unit,26.0)*bevel,bevel*.42,1.0,0.0);
  if(profile>0){
    optics=textureSampleLevel(response,linearFilter,vec2f(z/32.0,edgeLight*0.5+0.5),profile-1,0);
  }
  let bend=normal*min(r*.6,optics.r*unit);''')
s=s.replace('mix(thru,reflection,bevel*.42),1.25);\n  let edgeLight=dot(normal,normalize(vec2f(-.62,-.79)));\n  let glint=pow(abs(edgeLight),5.0);', 'mix(thru,reflection,optics.g),1.25);')
s=s.replace('''  let shadeBand=exp(-abs(z-2.6)*.67);
  sheet=sheet*(1.0-.17*shadeBand-.064*bevel);
  sheet+=pearl*bevel*(.035+.103*glint);
  sheet=mix(sheet,pearl,clamp(rim*(.39+.74*glint)+.025*bevel,0.0,1.0));''','''  if(profile>0){
    sheet=sheet*optics.b+pearl*optics.a;
  }else{
    let shadeBand=exp(-abs(z-2.6)*.67);
    sheet=sheet*(1.0-.17*shadeBand-.064*bevel);
    sheet+=pearl*bevel*(.035+.103*glint);
    sheet=mix(sheet,pearl,clamp(rim*(.39+.74*glint)+.025*bevel,0.0,1.0));
  }''')
s=s.replace('}`;\n\nconst count','}\n${materialShader}`;\n\nconst count')
s=s.replace("pipeline('shade','rgba8unorm')]);","""pipeline('shade','rgba8unorm'),
          pipeline('optics'),pipeline('prefilter'),pipeline('overlay')]);""").replace('[[x,y,bgra,rgba]','[[x,y,bgra,rgba,optics,prefilter,overlay]')
s=s.replace('      return true;','      this.material=new MaterialPass(d,{optics,prefilter,overlay},this.sampler);\n      return true;')
s=s.replace('    this.params?.destroy();','    this.material?.close();\n    this.params?.destroy();')
s=s.replace('''    this.groups=[group(this.pipelines.x,this.raw,[{binding:4,resource:this.samples.createView()}]),group(this.pipelines.y,this.rows),
      group(this.pipelines[format],this.raw,[{binding:3,resource:this.blur.createView()}])];''','''    this.groups=[group(this.pipelines.x,this.raw,[{binding:4,resource:this.samples.createView()}]),group(this.pipelines.y,this.rows)];
    this.groups.push(this.shadeGroup(this.blur));
  }
  shadeGroup(field){
    return this.device.createBindGroup({layout:this.pipelines[this.raw.format].getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:this.params}},{binding:1,resource:this.raw.createView()},
      {binding:2,resource:this.sampler},{binding:3,resource:field.createView()},
      {binding:5,resource:this.material.profiles.createView()}]});''')
s=s.replace('    if(!this.pipelines||','    this.early=false;this.shaped=0;\n    if(!this.pipelines||')
s=s.replace('    if(samples)this.device.queue.writeTexture','''    const pending=this.capture.pending;
    this.early=!!(center&&samples&&pending?.matched&&pending.filtered);
    if(samples&&!this.early)this.device.queue.writeTexture''')
s=s.replace('      this.values.set([x,y,w,h,','''      const profile=this.material.profile(kind);
      if(profile)this.shaped++;
      this.values[15+12*i]=profile;
      this.values.set([x,y,w,h,''')
s=s.replace('    for(const [index,pipeline,target]', '    if(!this.early)for(const [index,pipeline,target]')
s=s.replace('pass.setBindGroup(0,this.groups[2]);','pass.setBindGroup(0,this.early?this.shadeGroup(pending.filtered):this.groups[2]);')
p.write_text(s)
p=Path('app/display.mjs')
s=p.read_text()
s=s.replace('      this.glass.command(kind,source);','''      const {material,capture}=this.glass;
      material.submit(kind,capture.pending,capture.pending?.frameId===this.frameId?source:null);''').replace('this.glass.requests','material.requests').replace('this.glass.kinds','material.kinds').replace('this.glass.prepared','material.prepared')
s=s.replace('    this.glass?.reset();','    this.glass?.capture.reset();\n    if(!this.glassEnabled||this.closed)this.glass?.material?.reset();')
s=s.replace('        capture.begin(this.last);','        capture.begin(this.last);\n        if(capture.pending)capture.pending.frameId=this.frameId;')
s=s.replace('    this.last = frame;','    this.last = frame;\n    this.frameId=(this.frameId||0)+1;')
p.write_text(s)
