from pathlib import Path
src=Path('span')
out=Path('cadence2')
for name in ['extra.sh','isolated.mjs','qa.sh','verify.sh','regress.sh','ship.sh','restore.sh']:
 s=(src/name).read_text().replace('relay','folio').replace('span/','cadence2/')
 if name=='ship.sh':
  s=s.replace('cadence2/release/', 'span/release/').replace('span/release/folio.html','cadence2/release/folio.html').replace('dispatch/release/translate.rs','cadence2/final.rs').replace('python3 cadence2/wasm.py',"""grep -q 'region_page_index_distinguishes_holes_and_joins ... ok' stretch/all.log
grep -q 'page_index_splits_long_runs_and_stops_before_wrap ... ok' stretch/all.log
python3 cadence2/wasm.py""")
 (out/name).write_text(s)
s=(src/'wasm.py').read_text().replace('prism','relay').replace("b=get('stretch/relay.html')","b=get('stretch/folio.html')").replace('span/release/', 'cadence2/release/').replace('dispatch/release/','span/release/').replace('==1','==2').replace("b'vetro_training' not in v", "b'vetro_training' not in v and b'vetro_region_compare' not in v")
(out/'wasm.py').write_text(s)
