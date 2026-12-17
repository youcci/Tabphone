from pathlib import Path
p=Path('app/layers.mjs');s=p.read_text()
s=s.replace('// background scale, opacity, aspect ratio, expanding','// background scale, opacity, aspect ratio, reserved')
s=s.replace('  scene: vec4f,','  scene: vec4f,\n  // The outgoing window can already occupy only part of the last swap.\n  origin: vec4f,')
s=s.replace('  let corner=min(0.15,0.5*(1.0-abs(s)));','  let corner=min(0.16,0.5*max(0.0,1.0-abs(s)));')
a=s.index('  let foreground=');b=s.index('  return vec4f(mix',a)
s=s[:a]+'''  let foreground=pixel(g.origin.xy+p*g.origin.z)*g.scene.y;
  if(cover>=1.0){return vec4f(foreground,1);}
  // Diffuse the edges of the current swap into the uncovered area.
  // Never reuse a previous app's pixels or paint a guessed destination.
  let center=(in.uv-0.5)/g.scene.x+0.5;
  var left=vec3f(0);
  var right=vec3f(0);
  for(var i=0;i<12;i++){
    let row=center.y+(f32(i)-5.5)*0.024;
    let x=0.01+fract(f32(i)*0.618)*0.047;
    left+=pixel(vec2f(x,row));
    right+=pixel(vec2f(1.0-x,row));
  }
  let backdrop=mix(left,right,smoothstep(0.0,1.0,center.x))*0.051+vec3f(0.027,0.03,0.038);
'''+s[b:]
s=s.replace("size:32,","size:48,")
s=s.replace('  move({expanding,values,cancel})','  move({expanding,values,cancel,origin})')
s=s.replace('      this.current=[0.5,0.5,1,1,1,1];','''      this.origin=origin;
      this.current=[origin[0],origin[1],1,origin[2],values[4],1];''')
s=s.replace('last.h/last.w,0]','last.h/last.w,0,...this.origin,0]')
p.write_text(s)
p=Path('app/motion.mjs');s=p.read_text()
s=s.replace('          this.active={win,background};','''          const pos=win[POSITION].value;
          const origin=win.full?[0.5,0.5,1]:[pos[0]/win.width,pos[1]/win.height,scale];
          if(origin[0]<0||origin[0]>1||origin[1]<0||origin[1]>1)continue;
          this.active={win,background,origin,alpha:1};''')
s=s.replace('    const {win,background}=this.active;','    const {win,background,origin}=this.active;')
s=s.replace('background[OPACITY]?.value[0]??1','background[OPACITY]?.value[0]??this.active.alpha')
s=s.replace('    // During expansion','    this.active.alpha=alpha;\n    // During expansion')
s=s.replace('expanding:win.full,values','expanding:win.full,values,origin')
p.write_text(s)
