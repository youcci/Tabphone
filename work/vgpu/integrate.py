from pathlib import Path
p=Path('app/guest-metal.mjs')
s=p.read_text().replace('first 8 MiB hold a tar archive.','first 8 MiB hold the MBR and guest tools.').replace("  if(!archive?.length||archive.length>port)","  if(!archive?.length||archive.length>port-65536)").replace("  disks.transfer(0,0,archive,true);","""  // A swap partition starts beyond the relay. The disk is never saved.
  const mbr=new Uint8Array(512),v=new DataView(mbr.buffer);
  mbr[450]=0x82;
  v.setUint32(454,32768,true);v.setUint32(458,3*2**21-32768,true);
  mbr[510]=85;mbr[511]=170;
  disks.transfer(0,0,mbr,true);
  disks.transfer(0,65536,archive,true);""")
s=s[:s.index('export const runMetal')]+'''export const metalFlags=' --gpu @tab-metal --gpu-not cameracaptured --guest-env CA_DISABLE_PRECOMPILED_PIPELINES=1 --guest-env RB_DISABLE_GPU=1 --guest-env CA_DISABLE_COMPUTE_BLUR=1 --guest-env CA_DISABLE_BACKDROP_COMPUTE=1 ';
export const runMetal=`
(
set -e
test "$(cat /sys/block/vdc/serial)" = vetro-disk0
mkdir -p /tmp/metal
cd /tmp/metal
dd if=/dev/vdc of=kit bs=65536 skip=1 count=127
busybox tar xf kit
cp -R bundle/reims-graphics.bundle /data/root/System/Library/Extensions/
cp metalprobe /data/root/bin/
./metal-link &
server=$!
sleep 0.1
ikernel --root /data/root --gpu @tab-metal /bin/metalprobe || { code=$?; kill "$server"; exit "$code"; }
)
if [ $? = 0 ]; then echo METAL-READY; else echo WEB-EXIT=1; fi
`;
'''
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('{setupMetalDisk,runMetal}', '{setupMetalDisk,runMetal,metalFlags}').replace('let cpus=1,','let virtualGPU=false,metalStarted=false;\nlet cpus=1,')
s=s.replace("  if(mode==='metal'){","  if(virtualGPU&&!metalStarted){").replace("  const prefix='ikernel --root /data/root ';","  const prefix='ikernel --root /data/root '+(virtualGPU?metalFlags:'');")
s=s.replace("    guest('if [ \"$(cat /sys/block/vdc/serial)","""    if(virtualGPU)guest('test -b /dev/vdc1 && mkswap /dev/vdc1 && swapon /dev/vdc1 || echo WEB-SWAP-UNAVAILABLE');
    else guest('if [ "$(cat /sys/block/vdc/serial)""")
s=s.replace("  if (mode === 'boot' && !live", """  if(virtualGPU&&!metalStarted&&tail.includes('METAL-READY')){
    if(!tail.includes('Metal: QuartzCore glass verified'))throw Error('Missing GPU readback verification');
    metalStarted=true;tail='';
    if(mode==='metal'){state('Guest Metal verified');finish();return;}
    startProgram();
  }
  if (mode === 'boot' && !live""")
s=s.replace("if(mode==='metal')await setupMetalDisk", """virtualGPU=mode==='metal'||(mode==='boot'&&!!data.archive&&!data.resume);
  if(virtualGPU)await setupMetalDisk""")
s=s.replace("mode==='metal'?4:active?","virtualGPU?4:active?").replace("if(!live)throw Error('Wait until launchd","if(virtualGPU)throw Error('Live Metal resources cannot be saved');\n        if(!live)throw Error('Wait until launchd")
p.write_text(s)
p=Path('app/build.mjs')
s=p.read_text().replace("const metal=fs.", """const guest=fs.readFileSync('../virtual-metal/build/device.tar').toString('base64');
const descriptor=fs.readFileSync('../virtual-metal/device.igdv').toString('base64');
const metal=fs.""").replace("    .replace('__METAL_WASM__'", """    .replace('__METAL_DEVICE__',guest).replace('__METAL_DESCRIPTOR__',descriptor)
    .replace('__METAL_WASM__'""")
p.write_text(s)
p=Path('app/index.html')
s=p.read_text().replace('<script id="metal-worker"', '''<script id="metal-device" type="text/plain">__METAL_DEVICE__</script>
<script id="metal-descriptor" type="text/plain">__METAL_DESCRIPTOR__</script>
<script id="metal-worker"''')
s=s.replace('<label id="glass-label"', '''<label id="virtual-label" hidden title="Experimental cold boot only. Some system pipelines are unsupported."><input type="checkbox" id="virtual">Experimental Metal</label><label id="glass-label"''').replace('id="tools">iOS tools</button>', 'id="tools">iOS tools</button><button aria-pressed="false" id="metal">Metal test</button>')
s=s.replace(' <p><b>Liquid Glass</b>', ''' <p><b>Metal test</b> boots a disposable guest and runs a Metal app that sends command buffers to WebGPU. The app checks returned pixels from a QuartzCore glass shader. <b>Experimental Metal</b> also exposes the device to a fresh system boot. Unsupported pipelines may stop startup. Checkpoint restore and saving are unavailable with this option.</p>
 <p><b>Liquid Glass</b>''')
p.write_text(s)
p=Path('app/ui.css')
s=p.read_text().replace('.actions{gap:10px}', '.actions{gap:10px;flex-wrap:wrap}').replace('#compact-label,#glass-label','#compact-label,#glass-label,#virtual-label').replace('#compact,#glass{','#compact,#glass,#virtual{').replace('.modes button{height:35px;', '.modes button{height:35px;padding:0 10px;white-space:nowrap;')
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("const modes=[$('os'),$('tools')];","const modes=[$('os'),$('tools'),$('metal')];\nconst useGPU=()=>mode==='metal'||(mode==='boot'&&!checkpoint&&$('virtual').checked);")
s=s.replace("  $('compact-label').hidden=", """  $('virtual-label').hidden=mode!=='boot'||!!checkpoint||!navigator.gpu;
  $('compact-label').hidden=""")
s=s.replace("  $('hint').textContent=mode==='tools'?", """  $('hint').textContent=mode==='metal'?'Runs a guest Metal app and checks WebGPU output. Your checkpoint stays untouched.':
  useGPU()?'Experimental device. Unsupported Metal pipelines can stop startup. Checkpoint saving is disabled.':
  mode==='tools'?""")
s=s.replace("$('compact').onchange=hint;", "$('compact').onchange=hint;\n$('virtual').onchange=hint;").replace("mode=i?'tools':'boot';","mode=['boot','tools','metal'][i];")
s=s.replace("  $('cores').disabled=", "  $('virtual').disabled=running;\n  $('cores').disabled=").replace("  $('snapshot').hidden=!running||mode!=='boot';","  $('snapshot').hidden=!running||mode!=='boot'||useGPU();")
s=s.replace("complete?'iOS tools completed'", "complete?(mode==='metal'?'Guest Metal verified':'iOS tools completed')").replace("  $('hint').textContent=error||'Temporary writes", """  $('hint').textContent=error||(complete&&mode==='metal'?'Metal copy, fill and QuartzCore glass passed GPU readback in the guest.':
  'Temporary writes""").replace("original files are unchanged.';", "original files are unchanged.');")
s=s.replace("if(mode==='boot')$('hint').textContent=d.cpus", "if(mode==='boot'&&!useGPU())$('hint').textContent=d.cpus")
s=s.replace("    vm.postMessage({type:'start',mode,compute:", """    const metal=useGPU()?{archive:bytes('metal-device'),record:bytes('metal-descriptor'),compiler:bytes('metal-wasm')}:{};
    vm.postMessage({type:'start',...metal,mode,compute:""").replace('wasm},[wasm.buffer]);','wasm},[wasm.buffer,...Object.values(metal).map(bytes=>bytes.buffer)]);')
p.write_text(s)
