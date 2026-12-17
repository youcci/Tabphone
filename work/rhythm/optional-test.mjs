import {BlendQueue} from './blend.mjs';
import {REQUEST,DONE} from '../Vetro/web/node/blend.mjs';
test('each optional shader can fail without disabling its siblings',async()=>{
  const optional=[[MATRIX,'matrix',1],[TINT,'tint',2],[SAMPLE_HALF,'sampleHalf',4]];
  for(const [op,failed,flag] of optional){
    const slot=makeSlot();
    const control=new Int32Array(slot,0,CONTROL/4);
    // Present a waiting worker before the compilation promises settle.
    control.set([REQUEST,128,op,0]);
    const q=new BlendQueue({
      createShaderModule:({code})=>code,
      async createComputePipelineAsync({compute}){
        if(compute.entryPoint===failed)throw Error('unsupported shader');
        return compute.entryPoint;
      }
    },[slot]);
    try{
      await q.start();
      assert.equal(q.pipelines[OVER],'over');
      for(const [other,name] of optional)assert.equal(q.pipelines[other],other===op?null:name);
      assert.deepEqual([...control],[DONE,128,op,flag]);
      const run=blendImport(()=>{throw Error('disabled operation read guest RAM')},slot);
      assert.equal(run(0,128,op),0);
    }finally{q.close();}
    assert.equal(control[0],OFF);
  }
});

