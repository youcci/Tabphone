from pathlib import Path
src=Path('curve/ship.sh').read_text().replace('stretch/arc','stretch/stacklink').replace('curve/arc-', 'relay/stacklink-').replace('curve/arm.log','relay/arm.log').replace('curve/trim-repeat.log','relay/arc-repeat.log').replace('pathopt/trim.rs','relay/stacklink.rs').replace('curve/wasm.py','relay/wasm.py').replace('curve/verify.sh','relay/verify.sh').replace('in arc-gate arc-coverage', 'in stacklink-gate stacklink-coverage').replace('python3 relay/wasm.py',"""grep -q 'nested_link_and_stack_survive_faults_and_dispatcher_exits ... ok' stretch/native.log
grep -q 'stack link median' relay/arm.log
grep -q 'register link median' relay/arm.log
python3 relay/wasm.py""")
Path('relay/ship.sh').write_text(src)
Path('relay/verify.sh').write_text(Path('curve/verify.sh').read_text().replace('stretch/arc','stretch/stacklink'))
Path('relay/wasm.py').write_text(Path('curve/wasm.py').read_text().replace('stretch/arc','stretch/stacklink').replace('stretch/trim','stretch/arc').replace('pathopt/trim/','relay/base/').replace('curve/arc/','relay/stacklink/').replace('in a)==1','in a)==2'))
p=Path('Vetro/docs/specs/jit.md')
s=Path('relay/base/jit.md').read_text()
k='In a multi-block region the translator records integer register reads'
assert k in s
p.write_text(s.replace(k,"""The shared system dispatcher loads X0, X1, X30 (link register) and SP
once at chain entry. A linked transfer passes them with the instruction
count and next entry index as Wasm arguments. It still checks the
context, target PC and instruction budget. Every exit from a chain
writes all four values to their architectural slots, even if the last
region never used them. This includes faults and budget exits.
`X_LOCALS` changes the Wasm local indices only. State offsets and
register masks retain architectural order. Slot 31 holds SP, while
the zero register still reads as zero and discards writes.

"""+k))
