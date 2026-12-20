// SPDX-License-Identifier: AGPL-3.0-only
export function exitReason(text){
  return text.match(/Kernel panic[^\r\n]*|backboardd[^\r\n]*Metal failed to build render pipeline|BOOTEXIT=\d+(?=[\r\n])/)?.[0];
}
// No resource contents, guest handles or object references in the results.
export function queueStats(gpu){
  let queues=0,buffers=0,fences=0,waiters=0;
  for(const client of gpu.clients.values()){
    waiters+=client.waiting.size;
    for(const q of client.queues.values()){
      queues++;
      buffers+=q.pending.length;
      const wait=q.pending[0]?.wait;
      if(wait&&wait.event.value<wait.value)fences++;
    }
  }
  const {active,serial,answer}=gpu.link;
  return {serial,active,op:answer?.code??0,clients:gpu.clients.size,queues,buffers,
    fences,waiters,displayWaits:gpu.displayWaits.size,
    staged:(gpu.display?.frames.size??0)+(gpu.display?.pending?.size??0)+(gpu.display?.gpuFrames?.size??0)};
}
// Keep critical guest lines through a long backtrace, independent of the
// bounded scrolling console and without writing guest data to disk.
export class Diagnostics{
  chunks=[];
  incidents=[];
  size=0;
  partial='';
  append(s){
    this.chunks.push(s);
    this.size+=s.length;
    if(this.size>1048576||this.chunks.length>4096){
      const recent=this.chunks.join('').slice(-900000);
      this.chunks=[recent];this.size=recent.length;
    }
    const lines=(this.partial+s).split(/\r?\n/);
    this.partial=lines.pop().slice(-2048);
    for(const line of lines){
      // Guest app faults do not stop the VM. Keep their process, signal and
      // faulting address in the saved log even as subsequent frames scroll by.
      if(/ikernel: guest (?:fault |breakpoint |process ends on signal )/.test(line)||
         /abort_with_payload|BOOTEXIT=|kernel panic|pipeline rejected|metal link failed|fault at|fatal signal|segmentation fault|uncaught exception|terminated by signal|rejected (?:Metal buffer|GPU call)|WebGPU lost|kernel exited/i.test(line)){
        this.incidents.push(line.slice(-2048));
        if(this.incidents.length>64)this.incidents.shift();
      }
    }
  }
  report(){
    return ['Guest incidents',...this.incidents,'','Recent console',this.chunks.join('')].join('\n');
  }
}
