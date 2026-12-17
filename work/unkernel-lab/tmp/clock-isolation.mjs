import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
async function sample(speed){
  process.env.LAB_CLOCK_DIVISOR=speed;
  const {serve}=await import('../server.mjs?test='+speed);
  const {url,server,hashes}=await serve();
  try{
    const code=await fetch(url+'worker.js').then(r=>r.text());
    const diagnostic=await fetch(url+'diagnostic.js');
    assert.equal(diagnostic.status,speed===8?200:404);
    return {hashes,worker:createHash('sha256').update(code).digest('hex')};
  }finally{server.close();}
}
assert.deepEqual(await sample(1),await sample(8));
console.log('PASS identical comparison worker and binary hashes in both timing configurations')
