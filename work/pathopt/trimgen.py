from pathlib import Path
src=Path('pathopt/probe.py').read_text().replace('pathopt/places.rs','pathopt/trim.rs')
src=src.replace("(src/'translate.rs').write_text(s)", '''s=s.replace("            if self.flag_writes.packed {", """            let stores = 1 + u32::from(self.flag_writes.packed) + u32::from(self.flag_writes.result) + 2 * u32::from(self.flag_writes.operands);
            inc(f,12,5);inc(f,13,stores);
            if self.flag_writes.packed {""")
(src/'translate.rs').write_text(s)''')
Path('pathopt/trimprobe.py').write_text(src)
s=Path('pathopt/probe.sh').read_text().replace('places','trim').replace('pathopt/probe.py','pathopt/trimprobe.py').replace('pathopt/sample.mjs','pathopt/trimsample.mjs').replace('pathopt/gen.py','pathopt/trimapp.py')
Path('pathopt/trimprobe.sh').write_text(s)
s=Path('pathopt/reg.py').read_text().replace('pathopt/reg.log','pathopt/trim-sample.log').replace('v[:12]','v[:14]')
Path('pathopt/trimsum.py').write_text(s)
