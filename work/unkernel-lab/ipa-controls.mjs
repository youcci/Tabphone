// SPDX-License-Identifier: AGPL-3.0-only
import {ipaIssue} from './ipa.mjs';

export function ipaControls($,send){
  const area=$('installer'),pick=$('installIPA'),input=$('ipaFile'),progress=$('ipaProgress');
  const buttons=$('installedApps'),status=$('ipaStatus'),snapshot=$('snapshot');
  const tip='Choose or drop a trusted, unencrypted ARM64 IPA here. Up to 128 MiB, for this session only.';
  const apps=new Map();
  let ready=false,busy=false;
  function show(text,kind=''){
    status.textContent=text;
    status.dataset.kind=kind;
  }
  function sync(){
    pick.disabled=!ready||busy;
    for(const button of apps.values())button.disabled=pick.disabled;
    if(ready)snapshot.disabled=busy;
    progress.hidden=!busy;
  }
  function begin(request){
    if(!ready||busy)return;
    busy=true;
    progress.removeAttribute('value');
    sync();
    show(request.open?'Requesting launch…':'Preparing installer…');
    send(request);
  }
  function submit(files){
    if(!ready||busy)return;
    const file=files.length===1?files[0]:null;
    const issue=ipaIssue(file);
    if(issue)show(issue,'error');
    else begin({file});
  }
  pick.onclick=()=>input.click();
  input.onchange=()=>{submit(input.files);input.value='';};
  area.ondragover=e=>{e.preventDefault();if(!pick.disabled)area.dataset.hover='';};
  area.ondragleave=()=>delete area.dataset.hover;
  area.ondrop=e=>{
    e.preventDefault();e.stopPropagation();
    delete area.dataset.hover;
    submit(e.dataTransfer.files);
  };
  function reset(){
    ready=busy=false;
    input.value='';
    buttons.replaceChildren();
    apps.clear();
    delete area.dataset.hover;
    show('Start iOS to install trusted, unencrypted ARM64 apps for this session.');
    sync();
  }
  reset();
  return {
    reset,
    get busy(){return busy;},
    enable(active){
      ready=active;
      sync();
      if(active&&!busy)show(tip);
      else if(!active)show('Resume iOS to install or open an app.');
    },
    update({state,name,bundle,detail,percent,done,seconds}){
      if(!busy)return;
      const label=name||'App';
      const text={
        transfer:'Copying IPA into this session · '+percent+'%',
        validating:'Checking the IPA…',extracting:'Extracting '+label+'…',
        queued:'Waiting for the iOS installer…',waiting:'Waiting for an earlier installation…',
        checking:'Checking '+label+'…',moving:'Installing '+label+'…',
        registering:'Registering '+label+' with iOS…',restoring:'Restoring the previous app…',
        recovery:'Recovering the previous installation…',
        installed:label+' installed for this session.',opening:'Opening '+label+'…',
        requested:'Asked iOS to open '+label+'.',restored:'Update failed. The previous app was restored.',
        unconfirmed:'No receipt yet. Check iOS before trying again.'
      };
      if(state==='transfer')progress.value=percent;
      else progress.removeAttribute('value');
      if(state==='installed'){
        if(!apps.has(bundle)){
          const button=buttons.appendChild(document.createElement('button'));
          button.type='button';
          button.title=bundle;
          button.onclick=()=>begin({open:bundle});
          apps.set(bundle,button);
        }
        apps.get(bundle).textContent='Open '+label;
      }
      const ok=state==='installed'||state==='requested';
      const message=text[state]||detail||'The iOS installer rejected this app.';
      const elapsed=seconds>=15&&!done?' '+Math.floor(seconds/60)+'m '+seconds%60+'s elapsed. Keep this tab open.':'';
      show(message+elapsed,ok?'success':done?'error':'');
      if(done){busy=false;sync();}
    }
  };
}
