from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/panel_motion.rs')
s=src.read_text().replace('''            (573, 1) => {
                let alpha = block::<16>''','''            (166 | 573, 1) => {
                // CALayer.cornerRadius (in points) and opacity.
                let scalar = block::<16>''').replace('number(&alpha,','number(&scalar,')
assert 'let scalar' in s
src.write_text(s)
src=Path('app/motion.mjs')
s=src.read_text().replace('const BOUNDS=84, OPACITY','const BOUNDS=84, RADIUS=166, OPACITY')
s=s.replace('    let values=[0.5','    let radius;\n    let values=[0.5')
s=s.replace('      if(values[0]<0','''      // SpringBoard can animate a mask on a sibling plane. Only use
      // its radius when its entire geometry matches the outgoing
      // window in this transaction and address space.
      let corner=win[RADIUS]?.value;
      if(!corner){
        for(const plane of this.layers.values()){
          if(plane.space!==win.space||plane.full||!plane[RADIUS])continue;
          if(plane[SCALE]?.value[0]!==scale||
             !pos.slice(0,2).every((v,i)=>plane[POSITION]?.value[i]===v)||
             !rect.every((v,i)=>plane[BOUNDS]?.value[i]===v))continue;
          corner=plane[RADIUS].value;
          break;
        }
      }
      if(corner&&corner[0]>=0&&corner[0]<=win.width/2){
        radius=corner[0]/win.width;
        velocity.push(corner[1]/win.width);
      }
      if(values[0]<0''')
s=s.replace('    if(this.previous&&values.every((x,j)=>x===this.previous[j]))return;','''    if(this.previous&&values.every((x,j)=>x===this.previous[j])&&radius===this.active.radius)return;
    this.active.radius=radius;''').replace('values,origin,velocity};','values,origin,velocity,radius};')
src.write_text(s)
src=Path('app/layers.mjs')
s=src.read_text().replace('aspect ratio, reserved','aspect ratio, normalized corner radius')
s=s.replace('''  // Soft clip around the outgoing surface. The actual container mask and
  // wallpaper aren't individually available in the resolved IOSurface.
  let corner=min(0.16,0.5*max(0.0,1.0-abs(s)));''','''  // The actual container mask isn't in the resolved IOSurface. Use
  // the measured radius, limited by the currently interpolated bounds.
  let corner=min(g.scene.w,min(clip.x,clip.y*units.y));''')
s=s.replace('move({expanding,values,cancel,origin,velocity,seconds})','move({expanding,values,cancel,origin,velocity,seconds,radius})')
s=s.replace('    if(!this.current){\n      if(values','''    const estimate=s=>Math.min(0.16,0.5*Math.max(0,1-Math.abs(s)));
    if(!this.current){
      if(values''')
s=s.replace('1,origin[2],values[4],1];','1,origin[2],values[4],1,estimate(origin[2])];')
s=s.replace('    this.target=values;', '''    this.target=[...values,radius??estimate(values[3])];''')
s=s.replace('...this.current,last.h/last.w,0,...this.origin,0','...this.current.slice(0,6),last.h/last.w,this.current[6],...this.origin,0')
src.write_text(s)
