import {Backdrop} from '../app/backdrop.mjs';
import {MaterialScanner} from '../app/materials.mjs';
import {frame} from '../lens/analyze.mjs';
for(const src of ['live-home','live-second','live-clock']){
 const b=new Backdrop();b.begin(frame(src));
 let f=frame('ccfinal-settled');f.surface=1;f.swap=1;
 const m=new MaterialScanner();b.update(f,m.scan(f));console.log(src,b.count);
 f=frame('ccfinal-settled');f.surface=2;f.swap=2;b.update(f,m.scan(f)); console.log('next',b.count);
 f=frame('ctrl-settled');b.update(f,m.scan(f)); console.log('panel',b.count);
}
