from pathlib import Path
import shutil
base=Path('smooth/lab')
for d in ['Vetro/crates/vetro-machine/src','Vetro/crates/vetro-jit/src','Vetro/web/node','app']:
 shutil.copytree(d,base/d,dirs_exist_ok=True)
keys=['UIEventFetcher::_receiveHIDEvent:', 'UIApplication::_enqueueHIDEvent:', 'UIApplication::_handleHIDEvent:', 'UIApplication::sendEvent:', 'UIWindow::sendEvent:', 'UIPanGestureRecognizer::touchesBegan:withEvent:', 'UITapGestureRecognizer::touchesEnded:withEvent:', 'UIPanGestureRecognizer::touchesMoved:withEvent:', 'UIPanGestureRecognizer::touchesEnded:withEvent:', 'UIApplication::sendAction:to:from:forEvent:', 'CALayer::setBounds:', 'CALayer::setPosition:', 'CALayer::setOpacity:', 'CALayer::addAnimation:forKey:', 'CALayer::setCornerRadius:', 'CALayer::setFrame:']
labels={}
for f in ['chron/UIKitCore.txt','milestone/layer-study/table64.txt']:
 for l in Path(f).read_text().splitlines():
  a,*_,v=l.split()
  if v in keys:labels[v]=hex(int(a,16))
assert all(k in labels for k in keys),set(keys)-set(labels)
Path('chron/keys').write_text('\n'.join(keys))
pcs='|'.join(labels[k]for k in keys)
p=base/'Vetro/crates/vetro-jit/src/sys.rs'
s=p.read_text().replace('            | CA_WRITE', '            | CA_WRITE | '+pcs)
p.write_text(s)
p=base/'Vetro/crates/vetro-machine/src/panel.rs'
p.write_text(p.read_text().replace('CA_TRANSFORM | CA_WRITE)', 'CA_TRANSFORM | CA_WRITE | '+pcs+')'))
p=base/'Vetro/crates/vetro-machine/src/panel_motion.rs'
s=p.read_text().replace('    let signature = match pc {','''    let index=match pc {
        '''+','.join(labels[k]+'=>'+str(i+100) for i,k in enumerate(keys))+''', _=>0
    };
    if index>0{
        if (cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000)!=0x55435000{return None;}
        return Some([index as f64,0.,0.,0.,0.,0.,0.,0.]);
    }
    let signature = match pc {''')
p.write_text(s)
