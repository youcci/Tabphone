from pathlib import Path
src=Path('app/motion.mjs')
s=src.read_text().replace('this.opening={space,background:field,scale:modifier,at:now};','this.opening={space,background:field,scale:modifier};').replace('o.background&&now-o.at<2000','o.background')
src.write_text(s)
src=Path('app/measure.mjs')
s=src.read_text().replace('const response=interval.find(x=>(x.kind===kind||x.live)&&x.changed>=20);','''// Do not accept changes from an unrelated Home or Clock
            // refresh that was in flight at the instant of the input.
            const response=interval.find(x=>x.kind===kind&&x.changed>=20);''')
src.write_text(s)
