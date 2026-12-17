s=open("shipping2/run.mjs").read()
s=s[:s.index('   if(!(i%3)')]+open('turbo/steps').read()+s[s.index(' }\n await page.click(\'#stop'): ]
s=s.replace("import {build} from 'esbuild';","""import {stockScreen,dragScreen} from '../../app/metal-home-check.mjs';
const out=path.dirname(process.argv[1])+'/';
const steps=[['home','home',[0.615,0.466]],['clock','clock',[0.602,0.932]],['stopwatch','stopwatch','home'],['home','back','panel'],['panel','panel',[0.56,0.85]],['home','dismiss',[0.615,0.697]],['settings','settings','panel'],['panel','overlay']];""")
s=s.replace(" await page.click('#start');"," const t0=Date.now();let t=t0,k=0;\n await page.click('#start');").replace("console.log('Cold","console.log((Date.now()-t0)/1000,'Cold").replace("await page.waitForTimeout(2000)","await page.waitForTimeout(k?750:2000)").replace('console.log(i,state)','console.log(i,state,(Date.now()-t0)/1000)').replace('i-wake===27','i-wake>=20&&i-wake<48&&(i-wake-20)%20===0&&!k')
open('turbo/base/run.mjs','w').write(s)
