from pathlib import Path
p=Path('app/metal-render.mjs')
s=p.read_text()
a=s.index('      case 4102:')
b=s.index('      default:',a)
s=s[:a]+'''      case 4102:case 4104:case 4105:
        check(v.byteLength===(op===4102?24:op===4104?32:40)&&q(0)===3,'triangle draw');
        this.draw(q(1),q(2),op===4102?1:q(3),op===4105?q(4):0);break;
      case 4103:case 4107:case 4108:{
        check(v.byteLength===(op===4103?40:op===4107?48:64)&&q(0)===3&&q(2)<=1,'indexed triangle draw');
        const size=q(1)*(q(2)?4:2),offset=q(4);
        const first=offset-offset%4,last=Math.ceil((offset+size)/4)*4;
        const buffer=this.get(q(3),first,last-first);
        const base=op===4108?Number(v.getBigInt64(48,true)):0;
        check(base>=-2147483648&&base<=2147483647,'base vertex');
        this.draw(0,q(1),op===4103?1:q(5),op===4108?q(7):0,
          {buffer,offset,size,base,format:q(2)?'uint32':'uint16'});
        break;
      }
'''+s[b:]
s=s.replace('  draw(start,count){','''  draw(start,count,instances,firstInstance,index){
    check(count>0&&instances>0&&count*instances<=262144&&start+count<=0xffffffff&&
      firstInstance+instances<=0xffffffff&&this.draws.length<128,'draw limit');''')
s=s.replace('      return [this.get(pair[0],pair[1],(start+count)*pipe.buffers[i].arrayStride),pair[1]];', '''      const [id,offset]=pair;
      // The indices can come from an earlier GPU blit. Bind the available
      // vertex range without walking the index stream on the CPU.
      const size=index?this.cmd.objects.get(id)?.size-offset:(start+count)*pipe.buffers[i].arrayStride;
      return [this.get(id,offset,size),offset];''')
s=s.replace('viewport:this.viewport,count,start});','viewport:this.viewport,count,start,instances,firstInstance,index});')
s=s.replace('      pass.draw(d.count,1,d.start,0);','''      if(d.index){
        const {buffer,format,offset,size,base}=d.index;
        pass.setIndexBuffer(buffer,format,offset,size);
        pass.drawIndexed(d.count,d.instances,0,base,d.firstInstance);
      }else pass.draw(d.count,d.instances,d.start,d.firstInstance);''')
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('GPUBufferUsage.VERTEX|GPUBufferUsage.UNIFORM','GPUBufferUsage.VERTEX|GPUBufferUsage.INDEX|GPUBufferUsage.UNIFORM')
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('    memcpy(uniform.contents,vertices,sizeof(vertices));','''    memcpy(uniform.contents,vertices,sizeof(vertices));
    unsigned indices[3]={0,1,2};
    memcpy((char*)uniform.contents+2048,indices,sizeof(indices));''')
s=s.replace('      [draw drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];', '''      if(trial==4){
        [draw drawIndexedPrimitives:MTLPrimitiveTypeTriangle indexCount:3 indexType:MTLIndexTypeUInt32
          indexBuffer:uniform indexBufferOffset:2048];
      }else{
        [draw drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
      }''')
p.write_text(s)
