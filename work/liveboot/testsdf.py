from pathlib import Path
p=Path('app/check-blur.mjs')
s=p.read_text()
s=s.replace("    for(const [i,fs] of [...ImageTest.blurFunctions,'upsample_frag_lph',...ImageTest.alphaFunctions,...ImageTest.materialFunctions].entries()){", """    const modes=['r','minimal','cr','c','e','re','ce','all'];
    const analytic=['lph','lpf'].flatMap(s=>[
      ...modes.map(m=>'glass_background_sdf_'+m+'_'+s),'glass_foreground_sdf_'+s]);
    for(const [i,fs] of [...ImageTest.blurFunctions,'upsample_frag_lph',...ImageTest.alphaFunctions,...ImageTest.materialFunctions,...analytic].entries()){
      const sdf=i>=18,fp16=fs.endsWith('lph'),foreground=fs.startsWith('glass_foreground');""")
s=s.replace("const vs=i===17?", "const vs=sdf?'sdf_filter_vert_'+fs.slice(-3):i===17?")
s=s.replace("[92,i===17?3:4]", "[92,i>=17?3:4]")
s=s.replace('      }else{\n        // Sample on', '      }else if(!sdf){\n        // Sample on')
s=s.replace('      }\n      contents.set([1,0],192);', '''      }else{
        // Drive the analytical glass shaders with a centered 20x20 box.
        // Coordinates in attribute 1 are in pixels, attribute 2 is the UV.
        for(const [j,x,y] of [[0,0,1],[1,2,1],[2,0,-1]])
          contents.set([32*x-16,32*y-16,x,y],j*12+4);
        contents.fill(0,128);
        contents.set([10,10,0,0,1,0,0,1],128);
        const g=contents.subarray(140,220);
        g.set([1/32,0,0,1/32,2,0.5,2,0.2,-1,1,3,5,0,0.2,0,0.125,0,0,4,0.25]);
        if(foreground){
          g.fill(0,6);g[8]=1;g[12]=-1;g[13]=1;
        }else{
          for(let j=0;j<3;j++)for(let k=0;k<3;k++)half.setFloat16(640+24*j+k*10,1,true);
          g.set([1,1,1,1,0,2,5,10,0,6,0,1],40);
          for(const j of [56,59,62,65,76,78])g[j]=1;
          g[63]=2;g[68]=4;g[69]=0.5;g[73]=6;
          if(fp16)for(let j=0;j<40;j++)half.setFloat16(720+2*j,g[40+j],true);
          contents.set([0.2,0,1,1],224);
        }
        if(fp16)half.setFloat16(960,1,true);
        else contents[240]=1;
      }
      if(!sdf){
      contents.set([1,0],192);''')
s=s.replace('      half.setFloat16(640,0.5,true);','      half.setFloat16(640,0.5,true);\n      }')
s=s.replace('      if(i===14||i===17)render.textures', '''      if(sdf){
        render.fragment.set(6,[3,960]);
        if(!foreground)render.fragment.set(9,[3,896]);
      }
      if(i===14||i===17)render.textures''')
s=s.replace('        for(let y=0;y<32;y++)for(let x=0;x<32;x++){','''        if(sdf){
          const center=pixels[16*64+16],edge=pixels[16*64+6],corner=pixels[0];
          results[fs]=[center,edge,corner].map(p=>p.toString(16)).join(' ');
        }else for(let y=0;y<32;y++)for(let x=0;x<32;x++){''')
s=s.replace('.length,18);','.length,36);')
p.write_text(s)
