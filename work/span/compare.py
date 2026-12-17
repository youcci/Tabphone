from pathlib import Path
import sys
exec(Path('dispatch/pairs.py').read_text().split('def write_pairs')[0].replace("['pairone','pairtwo']","['one','two']").replace("name=tag+'-'+suffix","name='prism-'+tag+suffix"))
for tag in sys.argv[1:]:
 rows=runs(tag)
 print(tag,table(rows))
 print('initial',table(rows[::3]))
 print('later',table([r for i,r in enumerate(rows) if i%3]))
