from pathlib import Path
src=Path('dispatch')
out=Path('span')
tag='relay'
for name in ['extra.sh','isolated.mjs','qa.sh','verify.sh','regress.sh','ship.sh']:
 s=(src/name).read_text().replace('prism',tag).replace('dispatch/', 'span/')
 if name=='ship.sh':
  s=s.replace('span/release/', 'dispatch/release/').replace('dispatch/release/relay.html','span/release/relay.html').replace('orbit/parallel.rs','span/release/parallel.rs').replace("grep -q 'pass 34'", "grep -q 'pass 35'").replace('span/row.log','dispatch/row.log')
  s=s.replace('python3 span/wasm.py',"""grep -q 'workers_return_distinct_starts_and_receive_the_combined_hints ... ok' stretch/all.log
grep -q 'worker_hint_limit_includes_high_addresses_on_wasm32 ... ok' stretch/all.log
grep -q 'large multi-core saves' stretch/full-unit.log
grep -q 'hot_starts_survive_parallel_switches ... ok' span/hot.log
cmp span/release/checkpoint.mjs app/checkpoint.mjs
cmp span/release/tests.mjs app/tests.mjs
python3 span/wasm.py""")
 if name=='regress.sh':
  s=s.replace('echo pass >',"""(cd Vetro; CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo test --locked --release -p vetro-machine --test hot_hint) >span/hot.log 2>&1 || { tail -13 span/hot.log;exit 1; }
echo pass >""")
 (out/name).write_text(s)
s=(src/'wasm.py').read_text().replace('prism','relay').replace('lines','prism').replace('dispatch/release/', 'span/release/').replace('batchscan/release/', 'dispatch/release/').replace('for v in b.values())',"and b'vetro_training' not in v for v in b.values())").replace('==0','==1')
(out/'wasm.py').write_text(s)
