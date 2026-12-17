from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text()
a=s.index('const ENTRIES:')
b=s.index('pub fn translate',a)
s=s[:a]+s[a:b].replace('[&str; 11]', '[&str; 9]').split('    "D8F18H",')[0]+'''];
// The MPSImage separable filters share a parameter layout. Each horizontal
// and vertical entry still has its own instructions and specializations.
const FILTERS:[&str;10]=["D2F6","D2F10","D4F6","D4F10","D8F10","D8F14","D8F18","D8F22","D8F26","D8F30"];
const FIRST_KERNEL:usize=13;
fn filter_profile(name:&[u8])->Option<usize>{
    let (direction,base)=name.split_last()?;
    let vertical=match direction { b'H'=>0, b'V'=>1,_=>return None };
    FILTERS.iter().position(|f| f.as_bytes()==base).map(|i| FIRST_KERNEL+2*i+vertical)
}
fn filter_name(profile:usize)->Option<String>{
    let index=profile.checked_sub(FIRST_KERNEL)?;
    let dir=if index%2==0 {"H"}else{"V"};
    Some(format!("{}{dir}",FILTERS.get(index/2)?))
}

'''+s[b:]
s=s.replace('and 13–14 handle MPSImage.', 'and the remaining profiles handle MPSImage.')
s=s.replace('let kernel = matches!(profile, 13 | 14);','let kernel = profile >= FIRST_KERNEL;')
s=s.replace('    let entry = match profile {','    let filter;\n    let name = match profile {')
s=s.replace('        0..=4 => profile,','        0..=4 => ENTRIES[profile],')
s=s.replace('        5..=8 => profile - 5,','        5..=8 => ENTRIES[profile-5],')
s=s.replace('        9 | 10 if !params.is_empty() => profile - 4,','        9 | 10 if !params.is_empty() => ENTRIES[profile-4],')
s=s.replace('        13 | 14 => profile - 4,','        FIRST_KERNEL.. => {filter=filter_name(profile).ok_or("profile")?; &filter},')
s=s.replace('        11 | 12 if params.is_empty() => profile - 4,','        11 | 12 if params.is_empty() => ENTRIES[profile-4],')
s=s.replace('    let name = *ENTRIES.get(entry).ok_or("profile")?;\n','')
s=s.replace('if kernel { 192 }', 'if kernel { 256 }')
s=s.replace('#[unsafe(no_mangle)]\npub extern "C" fn compile(profile', '''#[unsafe(no_mangle)]
pub extern "C" fn image_profile()->usize{
    filter_profile(&INPUT.lock().unwrap()).unwrap_or_default()
}
#[unsafe(no_mangle)]
pub extern "C" fn compile(profile''')
s=s.replace('    #[test]\n    fn rejects_bad_libraries()', '''    #[test]
    fn filter_names_select_the_exact_program(){
        for i in 0..2*FILTERS.len(){
            let p=FIRST_KERNEL+i;
            let name=filter_name(p).unwrap();
            assert_eq!(filter_profile(name.as_bytes()),Some(p));
        }
        assert_eq!(filter_profile(b"D2F10HV"),None);
        assert_eq!(filter_profile(b"D8F18"),None);
        assert_eq!(filter_name(usize::MAX),None);
    }
    #[test]
    fn rejects_bad_libraries()''')
p.write_text(s)
p=Path("app/metal-compute.mjs")
s=p.read_text().replace("    check(name==='D8F18H'||name==='D8F18V','unsupported kernel');","""    const api=cmd.compiler;
    const entry=new TextEncoder().encode(name);
    check(entry.length>0&&entry.length<=8,'unsupported kernel');
    const ptr=api.reserve(entry.length);
    check(ptr,'kernel memory');
    new Uint8Array(api.memory.buffer,ptr,entry.length).set(entry);
    const profile=api.image_profile();
    check(profile,'unsupported kernel');""")
s=s.replace("name.endsWith('H')?13:14","profile").replace("Both image kernels use only","These image kernels use only")
p.write_text(s)
for p in [Path('README.md'),Path('vgpu/performance.md')]:
 s=p.read_text().replace('Compute support covers two image kernels.', 'Compute support targets the D2, D4 and D8 separable MPSImage filters with a matching 128-byte ABI. The guest readback test exercises the D8F18 pair.')
 p.write_text(s)
