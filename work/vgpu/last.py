from pathlib import Path
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('    const budget=count=>{','''    const reserve=n=>{
      scratchBytes+=n;
      check(scratchBytes<=64<<20,'temporary GPU memory limit');
    };
    const budget=count=>{''').replace('new Render(v,this,get,encoder,scratch,sync)', 'new Render(v,this,get,encoder,scratch,sync,reserve)').replace("              scratchBytes+=q(2);\n              check(scratchBytes<=32<<20,'fill limit');","              reserve(q(2));")
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('constructor(v,cmd,get,encoder,scratch,sync){','constructor(v,cmd,get,encoder,scratch,sync,reserve){').replace('Object.assign(this,{cmd,target,get,encoder,scratch,sync});','Object.assign(this,{cmd,target,get,encoder,scratch,sync,reserve});').replace('    const uniforms=gpu.createBuffer', '    this.reserve(464);\n    const uniforms=gpu.createBuffer').replace('        this.prior=gpu.createTexture','        this.reserve(t.width*t.height*t.bpp);\n        this.prior=gpu.createTexture')
p.write_text(s)
p=Path('app/check-guest-metal.mjs')
s=p.read_text().replace("      'Metal: QuartzCore glass verified']", "      'std_vert1_lph + luma_boost_lph','Metal: framebuffer fetch verified','Metal: QuartzCore glass verified']").replace('length>=6','length>=7')
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace('// The direct path binds the application\'s two textures and five constant\n// buffer ranges. It has no dependency on the display or the shape scanner.', """// The virtual device binds the application's own resources. It has no
// dependency on the display or the software renderer's shape scanner.""")
p.write_text(s)
p=Path('app/index.html')
s=p.read_text().replace('four QuartzCore glass shaders, shared events and a locked IOSurface.', 'four QuartzCore glass shaders, framebuffer fetch, shared events and a locked IOSurface.')
p.write_text(s)
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('// glass inputs, and 9 and 10 specialize the fixed-function color pair.', '// glass inputs, 9 and 10 specialize the fixed-function color pair,\n    // and 11 and 12 translate the framebuffer luminance adjustment.')
p.write_text(s)
