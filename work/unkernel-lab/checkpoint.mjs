// SPDX-License-Identifier: AGPL-3.0-only
// A single-use checkpoint, scoped to this worker. Disk overlays, Metal
// objects and the display remain alive. The CPU and RAM are re-created.
// No guest data leaves the worker. A refused save leaves the VM running.
export async function checkpoint(vm,gpu,opts={}){
  const idle=()=>!gpu.link.active&&!gpu.link.answer;
  if(!idle())throw Error('Metal is busy');
  const snapshot=await vm.snapshot({
    dropCaches:!!opts.dropCaches,
    async commit(_snapshot,signal){
      if(!idle())throw Error('Metal is busy');
      if(gpu.display?.flush)await gpu.display.flush();
      await gpu.gpu.queue.onSubmittedWorkDone();
      signal.throwIfAborted();
      if(!idle())throw Error('Metal changed during capture');
    }
  });
  const result=await vm.exited;
  if(result.kind!=='stopped')throw Error('Unexpected shutdown during capture');
  return snapshot;
}
