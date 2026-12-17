from pathlib import Path
p=Path("app/metal-commands.mjs")
s="import {generateMips} from './metal-mips.mjs';\n"+p.read_text()
s=s.replace('          case 12312:case 12313:', '''          case 12301:
            check(v.byteLength===8,'mipmap descriptor');
            generateMips(this,encoder,this.objects.get(q(0)),budget);break;
          // Shared resources are synchronized on submission. WebGPU manages
          // CPU/GPU layout transitions and has no separate managed copy.
          case 12304:case 12305:case 12306:case 12307:case 12311:{
            const t=this.objects.get(q(0)),sub=op%2===1;
            check(t?.kind==='texture'&&(sub?v.byteLength===24&&!q(1)&&q(2)<t.mips:v.byteLength===8),'texture synchronization');
            break;
          }
          case 12310:{
            const resource=this.objects.get(q(0));
            check(v.byteLength===16&&resource&&resource.kind===[null,'buffer','texture'][q(1)],'resource synchronization');
            break;
          }
          case 12312:case 12313:''')
s=s.replace('          case 12297:{','          case 12297:case 12298:{').replace('value=v.getUint8(24);', 'value=op===12298?u32(v,24):v.getUint8(24)*0x01010101;').replace('new Uint8Array(from.getMappedRange()).fill(value);','new Uint32Array(from.getMappedRange()).fill(value);')
p.write_text(s)
p=Path('app/metal-compute.mjs')
s=p.read_text().replace('      case 8213:case 8214:', '''      // Every image dispatch has its own WebGPU pass in the same command
      // encoder, including dispatches separated by an explicit barrier.
      case 8211:{
        const n=q(0);
        check(n<=256&&v.byteLength===8+n*16,'barrier length');
        for(let i=0;i<n;i++){
          const resource=obj(2+i*2);
          check(resource&&resource.kind===[null,'buffer','texture'][q(1+i*2)],'barrier resource');
        }
        break;
      }
      case 8212:
        check(v.byteLength===8&&q(0)>0&&q(0)<=3,'compute barrier scope');break;
      case 8213:case 8214:''')
p.write_text(s)
p=Path('app/metal-state.mjs')
s=p.read_text().replace('export function drawPipeline(render){','export function drawPipeline(render,primitive=3,index){').replace("  if(!depth&&frontFace==='cw'&&cullMode==='none')return pipe.pipeline;\n  const desc={...pipe.descriptor,primitive:{frontFace,cullMode}};","""  const topology=['point-list','line-list','line-strip','triangle-list','triangle-strip'][primitive];
  check(topology&&(!pipe.luma||primitive===3),'primitive type');
  if(!depth&&frontFace==='cw'&&cullMode==='none'&&primitive===3)return pipe.pipeline;
  const desc={...pipe.descriptor,primitive:{frontFace,cullMode,topology}};
  if(index&&(primitive===2||primitive===4))desc.primitive.stripIndexFormat=index.format;""")
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('      case 4100:', '''      case 4168:case 4169:
        check(q(0)===1,'multiple viewports');
        this.op(op===4169?4100:4101,new DataView(v.buffer,v.byteOffset+8,v.byteLength-8));break;
      case 4100:''').replace('      case 4150:', '''      case 4143:
        check(v.byteLength===16,'blend color');
        this.blendColor=[0,4,8,12].map(i=>v.getFloat32(i,true));
        check(this.blendColor.every(Number.isFinite),'blend constant');break;
      case 4150:''')
s=s.replace("&&q(0)===3,'triangle draw'","&&q(0)<=4,'primitive draw'").replace('op===4105?q(4):0);','op===4105?q(4):0,undefined,q(0));').replace("&&q(0)===3&&q(2)<=1,'indexed triangle draw'","&&q(0)<=4&&q(2)<=1,'indexed primitive draw'").replace("offset,size,base,format:q(2)?'uint32':'uint16'});","offset,size,base,format:q(2)?'uint32':'uint16'},q(0));")
s=s.replace('  draw(start,count,instances,firstInstance,index){','  draw(start,count,instances,firstInstance,index,primitive=3){').replace('const pipeline=drawPipeline(this);','const pipeline=drawPipeline(this,primitive,index);').replace('stencilRef:this.stencilRef,bind,vertices','stencilRef:this.stencilRef,blendColor:this.blendColor,bind,vertices').replace('      if(d.viewport)', '      if(d.blendColor)pass.setBlendConstant(d.blendColor);\n      if(d.viewport)')
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace("'dst-alpha','one-minus-dst-alpha','src-alpha-saturated'];","'dst-alpha','one-minus-dst-alpha','src-alpha-saturated',\n    'constant','one-minus-constant','constant','one-minus-constant'];").replace("    const srcFactor=factors[u32(v,at)]", """    if(at===136)check(u32(v,at)<13&&u32(v,at+4)<13,'separate blend alpha factor');
    const srcFactor=factors[u32(v,at)]""")
p.write_text(s)
