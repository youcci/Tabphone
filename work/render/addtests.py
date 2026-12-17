from pathlib import Path
src=Path('render/checkrows.rs').read_text()
wrap=Path('graphics/math/math.rs').read_text()
wrap=wrap[wrap.index('#[unsafe(no_mangle)]\npub unsafe extern "C" fn verify'):]
rows=src[src.index('fn main()'):].replace('fn main() {','#[unsafe(no_mangle)]\npub extern "C" fn rows() -> u32 {')
rows=rows[:rows.index(' println!')]+''' assert_eq!(cases,2520);
 assert_eq!(counts[1],3924000);
 counts[0] as u32
}
'''
Path('app/verify-pixels.rs').write_text('''// Test-only entry points for the isolated Wasm routines in check-pixels.mjs.
// The JS caller allocates the input and output buffers in newly grown memory.
#![no_std]
use core::arch::wasm32::*;
#[panic_handler]
fn panic(_: &core::panic::PanicInfo)->!{unreachable()}
include!("pixels.rs");

'''+wrap+'\n'+rows)
check=Path('render/checkmath.mjs').read_text()
check=check[check.index('const p=memory.grow'):]
Path('app/check-pixels.mjs').write_text("""// No guest files or GPU required. Build the production SIMD and row
// functions in isolation so the shipping VM needs no debug exports.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const machine=new URL('../Vetro/crates/vetro-machine/src/blend.rs',import.meta.url);
const code=fs.readFileSync(machine,'utf8');
function section(start,end){
  const i=code.indexOf(start),j=code.indexOf(end,i);
  assert.ok(i>=0&&j>i,'Missing pixel functions at '+start);
  return code.slice(i,j);
}
const dir=fileURLToPath(new URL('../Vetro/target/pixel-tests/',import.meta.url));
fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,'pixels.rs'),
  section('fn simd(','// Fixed-point span')+section('fn word(','fn wide(')+section('fn sample_local(','impl Scratch {'));
fs.copyFileSync(new URL('verify-pixels.rs',import.meta.url),path.join(dir,'verify.rs'));
fs.writeFileSync(path.join(dir,'Cargo.toml'),`[workspace]
[package]
name = "verify_pixels"
version = "0.0.1"
edition = "2024"
[lib]
crate-type = ["cdylib"]
path = "verify.rs"
[profile.release]
panic = "abort"
`);
execFileSync('cargo',['build','-Zbuild-std=core','--target','wasm32-unknown-unknown','--release'],{
  cwd:dir,stdio:'inherit',env:{...process.env,RUSTUP_TOOLCHAIN:process.env.RUSTUP_TOOLCHAIN||'nightly-2026-10-25',
    CARGO_TARGET_DIR:path.join(dir,'target'),RUSTFLAGS:'-C target-feature=+simd128,+bulk-memory'}
});
const file=path.join(dir,'target/wasm32-unknown-unknown/release/verify_pixels.wasm');
const {instance:{exports:{verify,memory,resample,pack,rows}}}=await WebAssembly.instantiate(fs.readFileSync(file));
const reads=rows();
assert.ok(reads>0&&reads<3924000);
console.log('Verified 2520 transforms,',reads,'reads for 3924000 neighbor pairs.');
"""+check)
