// SPDX-License-Identifier: AGPL-3.0-only
// Virtual names never go to an external resolver. The in-memory HTTP leg
// ends in this worker. Only the browser makes the outbound HTTPS request.
export const services=Object.freeze({
  'moschee-stage-v1.test':'https://app.moschee-stage.de',
  'moschee-v1.test':'https://app.moschee.io'
});
export const connectSources=Object.values(services).map(origin=>origin+'/api/public/').join(' ');

// unkernel's built-in Ethernet lease, gateway and DNS. Carryseed reads
// network-dns beside the guest root. /data is the session's private overlay.
export const networkSetup=`ip link set eth0 up &&
ip addr add 10.0.2.15/24 dev eth0 &&
ip route replace default via 10.0.2.2 dev eth0 &&
dns=$(mktemp /data/.tabphone-dns.XXXXXX) &&
echo 10.0.2.3 > "$dns" && mv -f "$dns" /data/network-dns`;

export function publicRoutes(report,request=fetch){
  return Object.fromEntries(Object.entries(services).map(([name,origin])=>[name,async req=>{
    const url=new URL(req.url);
    if(url.origin!=='http://'+name||!['GET','HEAD'].includes(req.method)||
       !url.pathname.startsWith('/api/public/')||/%2f|%5c|%25/i.test(url.pathname))
      return new Response(null,{status:403});
    const headers=new Headers({Accept:'application/json'});
    // The app supplies its publishable client identifier. Never copy a
    // login, cookie, referrer or arbitrary guest header into browser fetch.
    const client=req.headers.get('X-App-Token');
    if(client)headers.set('X-App-Token',client);
    const target=new URL(origin);
    target.pathname=url.pathname;
    target.search=url.search;
    try{
      const res=await request(target.href,{method:req.method,mode:'cors',credentials:'omit',
        referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',headers,
        signal:AbortSignal.any([req.signal,AbortSignal.timeout(14000)])});
      report(res.status);
      // Fetch may already have decompressed the response. Let the virtual
      // HTTP server frame the decoded bytes instead of using the wire length.
      return new Response(res.body,{status:res.status,
        headers:{'Content-Type':res.headers.get('content-type')||'application/octet-stream'}});
    }catch{
      if(!req.signal.aborted)report(0);
      return new Response(null,{status:502});
    }
  }]));
}
