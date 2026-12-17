p='app/check-fixed.mjs'
s=open(p).read().replace("    for(const [key,uv,bias,texture,mode] of [","""    // Distinct specializations from the display service during unlock,
    // Home and an app transition. Constants are Metal slot/value pairs.
    const transition=[
      ['noiseBlend',{8:1,21:1,29:50,35:1,36:32}],
      ['noiseOverlay',{8:1,21:1,29:43,35:1,36:32}],
      ['shape',{5:2,39:1,47:46}],
      ['auxiliary',{16:1,28:61,29:43,35:1}],
      ['maskWrite',{34:1,39:1,47:46}],
      ['maskRead',{15:0,28:68,29:43,35:1,55:2}],
      ['dualCoordinates',{28:5,32:2,52:1,54:1,56:2}],
      ['dualSampler',{16:1,28:5,32:2,47:1,48:35,52:1,54:1}],
      ['point',{3:1,5:2,7:0,15:0,28:13,32:0,51:0,53:0}],
      ['clampedUV',{47:38,49:5}],
      ['gammaLUT',{8:1,10:1,21:1,23:1,36:32,57:3,59:721154}]
    ];
    for(const [key,uv,bias,texture,mode,extra] of [""").replace("['wakeEdge',1,0,0,3]]){", """['perspective',1,1,1,2,{46:1}],
      ['wakeEdge',1,0,0,3],...transition.map(([name,args])=>[name,1,1,1,4,args])]){""")
s=s.replace('      const constant=(offset,i)=>{','''      if(mode===4)Object.assign(args,{32:1,51:1});
      Object.assign(args,extra);
      if(key==='maskWrite'){
        set(100,2);set(160,0);set(168,115);set(200,15);
      }
      if(key==='point'){
        set(92,2);set(564,16);
        set(580,29);set(592,3);set(596,27);set(600,8);
      }
      const constant=(offset,i)=>{''')
s=s.replace("      gpu.pushErrorScope('validation');",'''      if(mode===4){
        if(key==='gammaLUT'&&(!pipe.gamma||pipe.colorBytes!==88))throw Error('gamma bindings');
        if(key==='maskWrite'&&pipe.slot!==1)throw Error('mask attachment');
        if(key==='dualSampler'&&(!pipe.dualUV||!pipe.aux))throw Error('dual sampler');
        results[key]='ok';
        continue;
      }
      gpu.pushErrorScope('validation');''').replace(".length,7);",".length,19);")
open(p,'w').write(s)
