// The panel socket exists inside the Wasm machine's virtual network.
// Wire format documented in Carryseed kernel/hostlink.h.
export class Panel {
  constructor(report) {
    this.report = report;
    this.header = new Uint8Array(16);
    this.spare = null;
    this.payload = null;
    this.have = 0;
  }
  recycle(buffer) {
    this.spare = buffer;
  }
  feed(bytes) {
    for (let at = 0; at < bytes.length;) {
      const buf = this.payload || this.header;
      const n = Math.min(buf.length - this.have, bytes.length - at);
      buf.set(bytes.subarray(at, at + n), this.have);
      this.have += n;
      at += n;
      if (this.have < buf.length) continue;
      this.have = 0;
      const view = new DataView(this.header.buffer);
      const [tag, w, h, seq] = [0,4,8,12].map(i => view.getUint32(i,true));
      if (this.payload) {
        this.payload = null;
        this.report({type:'frame', w, h, seq, pixels:buf.buffer}, [buf.buffer]);
      } else if (tag === 0x42464449 && w && h && w<=4096 && h<=4096) {
        this.payload = new Uint8Array(this.spare?.byteLength===w*h*4 ? this.spare : w*h*4);
        this.spare = null;
      } else if (tag === 0x57504449) {
        this.report({type:'power', on:!!w, hz:h});
      } else if (tag !== 0x52534449) throw Error('Unexpected virtual display packet');
    }
  }
}

// Cold boots only. Keep the 390 × 844 point phone layout when reducing
// the backing scale. A restored guest has already chosen its panel.
export function displayOptions(reduced=false) {
  return reduced?'--phone-display 780x1688@2 --refresh 10':'--refresh 15';
}

export function inputPacket({key, page=12, down, phase, x, y, finger=0, hostPictures, wheel, sensor}) {
  const b = new DataView(new ArrayBuffer(20));
  if(hostPictures!==undefined){
    b.setUint32(0,0x504e4449,true); // IDNP, skip only pictures shown by the GPU host
    b.setUint32(4,+!hostPictures,true);
    return new Uint8Array(b.buffer);
  }
  if(wheel){
    b.setUint32(0,0x52434449,true); // IDCR, wheel scroll (dy, dx)
    b.setFloat32(4,wheel.dy||0,true);
    b.setFloat32(8,wheel.dx||0,true);
    return new Uint8Array(b.buffer);
  }
  if(sensor){
    b.setUint32(0,0x4e534449,true); // IDSN, sensor reading (id, x, y, z)
    b.setUint32(4,sensor.id>>>0,true);
    b.setFloat32(8,sensor.x||0,true);
    b.setFloat32(12,sensor.y||0,true);
    b.setFloat32(16,sensor.z||0,true);
    return new Uint8Array(b.buffer);
  }
  b.setUint32(0, key ? 0x594b4449 : 0x43544449, true);
  if (key) {
    b.setUint32(4, page, true);
    b.setUint32(8, key, true);
    b.setUint32(12, +down, true);
  } else {
    b.setUint32(4, finger, true);
    b.setUint32(8, phase, true);
    b.setFloat32(12, x, true);
    b.setFloat32(16, y, true);
  }
  return new Uint8Array(b.buffer);
}

// Browser pointer events can arrive much faster than the virtual clock.
// Bound the move backlog, preserve gesture edges and pace them in guest time.
export class PanelInput {
  constructor(){this.clear();}
  clear(){
    this.queue=[];
    this.ready=0;
    this.partial=null;
  }
  push(e){
    const q=this.queue;
    if(e.phase===1&&!e.delay){
      const f=e.finger||0;
      let moves=0;
      for(let i=q.length-1;i>=0&&q[i].phase===1&&(q[i].finger||0)===f;i--)moves++;
      if(moves>=10) {
        // Keep the entire stroke shape when thousands of motion samples arrive.
        const first=q.length-moves;
        q.splice(first,moves,...q.slice(first).filter((_,i)=>i%2===0));
      }
    }
    q.push(e);
  }
  pump(socket,sec){
    if(sec<this.ready)return;
    if(!this.partial){
      const event=this.queue.shift();
      if(!event)return;
      this.partial=inputPacket(event);
      this.gap=event.delay??(event.key ? .025 : event.phase===1 ? .006 : .016);
    }
    this.partial=this.partial.subarray(socket.send(this.partial));
    if(!this.partial.length){
      this.partial=null;
      this.ready=sec+this.gap;
    }
  }
}

// A consistent, one-click version of the bottom-edge gesture. Times are
// measured on the emulated phone, even when frames take seconds to arrive.
export function swipeUp(stream){
  const count=12;
  for(let i=0;i<=count;i++){
    stream.push({phase:i?1:0,x:.5,y:.997-.66*i/count,delay:.008});
  }
  stream.push({phase:2,x:.5,y:.337});
}

// A slow cold boot can let the phone turn its display off before the first
// Lock Screen frame. Wake it once if the only frame so far was the initial
// image. Never override a user action, a resumed phone or a later idle lock.
export class BootWake {
  frames=0;
  wakeAt=null;
  cancelled=false;
  observe(message,sec) {
    if(message.type==='frame' && ++this.frames>1)this.cancelled=true;
    if(message.type==='power'){
      this.wakeAt=!message.on && this.frames===1 ? sec+1 : null;
    }
  }
  due(sec) {
    if(this.cancelled||this.wakeAt===null||sec<this.wakeAt)return false;
    this.cancelled=true;
    return true;
  }
}
