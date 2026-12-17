from pathlib import Path
p=Path("app/metal-pipeline.mjs")
s=p.read_text()
s=s.replace("  const half=vs==='variable_blur_vert_lph';", """  if(vs==='sdf_filter_vert_lph'||vs==='sdf_filter_vert_lpf'){
    const half=vs.endsWith('_lph'),suffix=half?'_lph':'_lpf',vertex=half?118:128;
    const foreground=fs==='glass_foreground_sdf'+suffix;
    const mode=foreground?8:glassModes.findIndex(m=>fs==='glass_background_sdf_'+m+suffix);
    if(mode>=0)return {vertex,fragment:vertex+1+mode,half,foreground,analytic:true};
    return;
  }
  const half=vs==='variable_blur_vert_lph';""")
s=s.replace('const prelude=`','export function glassPrelude(analytic){return `',1)
s=s.replace('array<vec4u,29>', 'array<vec4u,${analytic?32:29}>',1)
s=s.replace('  let footprint=fwidth(airSdf(v.sdf,0u).x);',"  let footprint=${analytic?'0.0':'fwidth(airSdf(v.sdf,0u).x)'};")
s=s.replace('`;// Metal\'s','`;}\n// Metal\'s').replace("`;\n// Metal's","`;}\n// Metal's")
s=s.replace('colorPrelude(textured):prelude)', 'colorPrelude(textured):glassPrelude(glass.analytic))')
s=s.replace("halfGlass:glass?.half,","analytic:glass?.analytic,halfGlass:glass?.half,")
p.write_text(s)
p=Path("app/metal-render.mjs")
s=p.read_text()
i=s.index('    if(glass)check(')
j=s.index('    const gpu=this.cmd.gpu;',i)
s=s[:i]+"""    if(glass)for(const input of pipe.analytic?[source]:[source,distance]){
      check(input?.kind==='texture'&&input.glass&&input.handle!==this.target.handle,'glass inputs');
      if(!this.inputs.has(input))this.sync(input,false);
      this.inputs.add(input);
    }
"""+s[j:]
s=s.replace('pipe.siri?512:464','pipe.siri||pipe.analytic?512:464')
s=s.replace('copy(this.fragment,1,0,80);','copy(this.fragment,1,0,pipe.analytic?128:80);')
s=s.replace('copy(this.fragment,1,0,pipe.halfGlass?240:320);','copy(this.fragment,1,0,(pipe.halfGlass?240:320)+(pipe.analytic?48:0));')
s=s.replace('copy(this.fragment,9,320,28);','copy(this.fragment,9,pipe.analytic?464:320,28);')
s=s.replace('copy(this.fragment,6,352,pipe.halfGlass?2:4);','copy(this.fragment,6,pipe.analytic?496:352,pipe.halfGlass?2:4);')
s=s.replace('copy(this.vertex,3,432,32);','copy(this.vertex,3,432,pipe.analytic?16:32);')
s=s.replace('entries.push({binding:1,resource:gpuView(source)},\n        {binding:2,resource:gpuView(distance)},{binding:3,resource:this.cmd.glassSampler});','entries.push({binding:1,resource:gpuView(source)},{binding:3,resource:this.cmd.glassSampler});\n      if(!pipe.analytic)entries.push({binding:2,resource:gpuView(distance)});')
p.write_text(s)
