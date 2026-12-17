s=s.replace('machine.setJit(jitOptions.threshold,jitOptions.batch);','machine.setJit(jitOptions.threshold,jitOptions.batch,{profile:true});')
s=s.replace('profAt=now;', '''if(now>22000&&(!self.sampleTime||now-self.sampleTime>30000)){
      const sample=machine.jitProfile(22);
      if(sample) for(let j of sample.split('\\n').slice(0,115))console.log('P:',j);
      self.sampleTime=performance.now();
    }
    profAt=now;''')
