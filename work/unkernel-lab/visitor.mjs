// SPDX-License-Identifier: AGPL-3.0-only
// Build a standalone system launcher from the same layout as the lab.
// Reject template changes instead of shipping inactive benchmark controls.
export function visitorPage(input,relay=false,version='v27'){
  let html=input;
  const ver=String(version||'').replace(/[^a-zA-Z0-9._-]/g,'');
  function replace(pattern,text){
    if(!pattern.test(html))throw Error('Review visitor template for '+pattern);
    html=html.replace(pattern,text);
  }
  replace(/<title>Tabphone Lab<\/title>/,ver?`<title>Tabphone ${ver}</title>`:'<title>Tabphone</title>');
  replace(/<body>/,ver?`<body data-visitor data-version="${ver}">`:'<body data-visitor>');
  if(relay){
    replace(/<title>Tabphone[^<]*<\/title>/,ver?`<title>Tabphone ${ver} · Internet</title>`:'<title>Tabphone Internet</title>');
    replace(/>moschee.io public data<\/label>/,'>Internet access for all apps</label>');
    replace(/Adapt the session copy[^<]*/,'Allow iOS and installed apps to reach the public internet through your private relay. Only install apps you trust. Networking leaves IPAs untouched.');
  }
  replace(/<\/span>Tabphone Lab /,'</span>Tabphone ');
  if(ver)replace(/<span id="appVersion" class="ver">[^<]*<\/span>/,`<span id="appVersion" class="ver">${ver}</span>`);
  replace(/<div id="chart">.*?(?=<div id="phone">)/,'');
  replace(/<h1>Carryseed on unkernel<\/h1>\n<p>Boot iOS .*?<\/p>/,
    '<h1>Start a local iOS session</h1>\n<p>Choose your prepared Carryseed disks together or one at a time. They stay on this computer. Stopping the session or closing the tab discards your changes.</p>');
  replace(/<strong>Choose or drop the three Carryseed files<\/strong>/,'<strong>Choose or drop the two Carryseed disks</strong>');
  replace(/Image · rootfs.img · data.img/,'rootfs.img · data.img');
  replace(/<label class="row"[^>]*>Carryseed guest kernel[\s\S]*?<\/select><\/label>/,
    '<select id="guest" hidden aria-label="Guest kernel"><option value="0.3.1" selected>Carryseed 0.3.1</option></select>');
  replace(/<select id="mode"[^>]*>.*?<\/select>/,
    '<select id="mode" hidden aria-label="Run mode"><option value="boot" selected>System boot</option></select>');
  replace(/<div id="bench" hidden>[\s\S]*?<\/div>/,'<div id="bench" hidden></div>');
  replace(/<details open><summary>Guest console/,'<details><summary>Guest console');
  replace(/<div id="probe"><\/div>/,
    '<p class="small">Use a recent 64-bit desktop Chromium browser with hardware WebGPU. Keep this tab visible. Save &amp; pause stores a local checkpoint in this browser.</p><div id="probe" hidden></div>');
  replace(/<\/style>/,'#actions .primary{flex:1}#controls button{padding-inline:13px}#stage{min-height:0}#phone{width:min(calc(100% - 18px),clamp(225px,calc((100vh - 256px) * .462),340px))}@media(max-width:860px){#phone{width:min(calc(100% - 18px),280px)}}\n</style>');
  return html;
}

// Names here must match the system paths selected by client.mjs.
export function visitorAssets(paths,customKernel){
  const keys=['ikernel-system','kwbox','probe','astc','kit','record','compiler',
    ...(paths.lz4?['lz4']:[]),
    ...(paths['jit-emitter']?['jit-emitter']:[]),
    customKernel?'unkernel-system':'unkernel'];
  return Object.fromEntries(keys.map(key=>{
    if(!paths[key])throw Error('Missing system asset '+key);
    return [key,paths[key]];
  }));
}
