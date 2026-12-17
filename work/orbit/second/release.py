from pathlib import Path
src=Path('orbit/ship.sh').read_text().replace('thermal','secondway').replace('orbit/secondway/exec.rs','orbit/thermal/exec.rs').replace('orbit/secondway/step.rs','orbit/thermal/step.rs').replace('orbit/fusion.rs','orbit/second/candidate.rs').replace('orbit/wasm.py','orbit/second/wasm.py').replace('orbit/verify.sh','orbit/second/verify.sh').replace('orbit/secondway-compare.log','orbit/second/arms.log')
src=src.replace('grep -q \'mixed transfer median\'', '''grep -q 'tlbi_forgets_grouped_transfers_in_both_ways ... ok' stretch/native.log
grep -q 'conflicting mixed transfer median' ''').replace('median\'  orbit','median\' orbit')
Path('orbit/second/ship.sh').write_text(src)
Path('orbit/second/verify.sh').write_text(Path('orbit/verify.sh').read_text().replace('thermal','secondway'))
src=Path('orbit/docs.py').read_text().replace('thermal','secondway').replace('46 native JIT tests','47 native JIT tests')
src=src.replace("Path('README.md').write_text(src)",'''src=src.replace('The fast path checks the entire address range, permissions and alignment', 'The fast path checks both entries of the selected cache slot as needed. It verifies the entire address range, permissions and alignment')
src=src.replace("The browser check also crosses page boundaries.", """A second comparison alternated between the two new builds three times. With two data pages 4 MiB apart competing for a translation slot, the mixed loop took 4.20 ms with the first entry alone and 1.00 ms with both. The single-page case measured 0.80 ms with either version. The additional native test remaps a page with tagged and untagged aliases and verifies both cached addresses after invalidation.

The browser check also crosses page boundaries.""")
src=src.replace('The single-core Chromium test alternated between the two releases in three pairs.', 'The first single-core Chromium comparison alternated between the previous release and the intermediate build with mixed transfers and cold arithmetic in three pairs.').replace('| 65,536 iterations | Previous | Current |','| 65,536 iterations | Previous | Intermediate |')
src=src.replace('cargo test --locked --release -p vetro-jit-native --test sys_parity mixed_runs','cargo test --locked --release -p vetro-jit-native --test sys_parity mixed_runs tlbi_forgets_grouped')
src=src.replace('Three additional round trips counted the instructions', 'On the intermediate build, three additional round trips counted the instructions')
src=src.replace('A region entry can load',Path('orbit/second/report.md').read_text().strip()+'\\n\\nA region entry can load')
Path('README.md').write_text(src)''')
Path('orbit/second/docs.py').write_text(src)
