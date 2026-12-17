from pathlib import Path
for name in ['worker.mjs','metal-commands.mjs','metal-tests.mjs']:
 p=Path('app')/name
 s=p.read_text()
 for key,new in [('run','runMs'),('cmd','commandMs'),('draws','submissions'),('enc','encodeMs'),('reads','uploadMs'),('wait','waitMs'),('copy','writebackMs')]:
  s=s.replace('profile.'+key,'profile.'+new)
  s=s.replace('profile={'+key+':0','profile={'+new+':0')
  lines=s.splitlines(keepends=True)
  s=''.join(line.replace(','+key+':0',','+new+':0') if 'profile={' in line else line for line in lines)
 p.write_text(s)
p=Path('Vetro/docs/specs/jit.md')
s=p.read_text().replace('region never used them. This includes faults and budget exits.', '''region never used them. This includes faults and budget exits.

The system JIT passes the checked jump word through `JitState.entry` to
the shared dispatcher. This saves a repeated cache probe. The generated
dispatcher still rechecks the step limit because another core can lower
it. A shared chain has already tried both ways when it returns NEXT.
On a miss, the dispatcher calls the resolver once and uses the returned
word on success. A zero word signals a budget stop and bypasses the
resolver. Private tables keep the original dispatcher lookup.''')
s=s.replace('and invalidated code start new epochs. With 4 KiB granules, a TLBI by VA invalidates\njump targets in the corresponding 1 GiB range. The data index stores the\nmapping size at fill, including when a displaced entry moves to the second\nway.', '''and invalidated code start new epochs. With 4 KiB granules a TLBI by VA
uses separate jump and data indexes. Both record the mapping size at
fill and preserve it when moving an entry to the second way. The memoized
fetch translation carries its original size through a jump cache miss.''')
p.write_text(s)
