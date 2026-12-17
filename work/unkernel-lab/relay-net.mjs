// SPDX-License-Identifier: AGPL-3.0-only
// One Wisp transport for unkernel's network device. The guest owns TLS.
// Resolve the endpoint relative to the worker in the same private session.
// No user-supplied server URL and no public fallback.
import {wispBackend} from './vendor/js/core/net-wisp.ts';

export function relayNetwork(report){
  const endpoint=new URL('./wisp/',self.location.href);
  endpoint.protocol=endpoint.protocol==='https:'?'wss:':'ws:';
  const stats={state:'waiting',tcp:0,udp:0,received:0,failed:0};
  let timer,stopped=false;
  function changed(){
    if(!timer&&!stopped)timer=setTimeout(()=>{timer=null;report({...stats});},1000);
  }
  const net=wispBackend(endpoint.href,{
    // Never log the private URL, destination, credentials, or payloads.
    log(message){
      if(message.includes('wisp connected:'))stats.state='connected';
      else if(message.includes('offline')||message.includes('connection closed'))stats.state='offline';
      changed();
    }
  });
  function events(ev,key){
    return {...ev,
      [key](data){stats.received+=data.length;changed();ev[key](data);},
      onClose(error){if(error){stats.failed++;changed();}ev.onClose(error);}
    };
  }
  return {...net,
    connect(addr,ev){stats.tcp++;changed();return net.connect(addr,events(ev,'onData'));},
    udp(addr,ev){stats.udp++;changed();return net.udp(addr,events(ev,'onMessage'));},
    close(){stopped=true;clearTimeout(timer);net.close();}
  };
}
