from pathlib import Path
for file in ['results.py','isolated.mjs','extra.sh','ship.sh','verify.sh','wasm.py']:
 s=Path('relay/'+file).read_text().replace('stacklink','smooth').replace('arc-repeat','stacklink-repeat').replace("'arc','smooth'","'stacklink','smooth'").replace('stretch/arc.html','stretch/stacklink.html').replace('relay/','smooth/')
 if file=='results.py':s=s.replace("Path('smooth/'", "Path('lookup/'")
 if file=='isolated.mjs':s=s.replace("'tint'","'tint','merge'")
 if file=='extra.sh':s=s.replace('HALF_SPANS=1','MERGES=1 HALF_SPANS=1')
 if file=='wasm.py':s=s.replace('smooth/base/', 'lookup/base/').replace('a)==2','a)==0')
 if file=='verify.sh':s=s.replace("for rel in [", "for rel in ['Vetro/crates/vetro-machine/src/merge.rs','Vetro/crates/vetro-machine/src/half.rs',")
 if file=='ship.sh':
  s=s.replace('carryseed,shape,blend','carryseed,half,merge,shape,blend').replace('curve/arc/sys.rs','smooth/smooth/sys.rs').replace('smooth/smooth.rs','smooth/smooth/translate.rs').replace('for f in shape blend; do cmp "curve/arc/', 'for f in half merge shape blend; do cmp "smooth/smooth/')
  for l in ['smooth-first','smooth-repeat','stacklink-repeat']:s=s.replace('smooth/'+l+'.log','lookup/'+l+'.log')
  s=s.replace('python3 smooth/wasm.py', '''grep -q 'second_way_observes_alignment_and_faults ... ok' stretch/native.log
grep -q 'merge_matches_arm64_pixels_and_cumulative_flags ... ok' stretch/all.log
grep -q '524288' smooth/verified.log
grep -q '65536' smooth/browser.log
grep -q 'WebGPU table pixels' stretch/smooth-coverage.log
python3 smooth/wasm.py''')
 Path('smooth/'+file).write_text(s)
