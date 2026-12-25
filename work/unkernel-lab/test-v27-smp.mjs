// SPDX-License-Identifier: AGPL-3.0-only
// kw-v27-policy.py and kw-v27-linux.py in a real kernel: Linux on four CPUs in Node, whose JIT host installs
// modules in the call, or late and in any order, loses some and refuses some. Each time PID 1 (test-v27-smp.c) has
// to compute what it computes elsewhere, no CPU may enter a table slot that holds no code, the code that comes late
// has to be used, and a ring of one CPU's doorbell has to make the running tasks of all CPUs call user_mode_loop()
// again, without waking a sleeping one.
//   gcc -O2 -static -pthread test-v27-smp.c -o init    (on aarch64 Linux, e.g. in the build container)
//   node test-v27-smp.mjs <vmlinux32.wasm> <init> [<jit-emitter.wasm> of the same engine]
// The engine needs KW_V27_SAFE_GROW=1; the other flags may be anything. The SDK is vendor/js, or js.
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {cpSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const computed=`R worker 828f5d83216bbb3d
R worker a0e33a7931646157
R worker a05a211e3177d66d
R worker a51175f9007255da
R worker aa96583fd9bc6196
R worker 314e7aa31345ca4a
R smc 00000000d8861d92 0
R pipe d75c87aa032a75b9`;

// ---- The host: a copy of the SDK --------------------------------------------------------------------
const helpers=`import { workerData } from "node:worker_threads";
import { createEmitter } from "${new URL('jit-emitter.mjs',import.meta.url)}";
interface Test { count: Int32Array; loop: number; late: number; lost: number; refused: number; emitter?: WebAssembly.Module }
const TEST = ((globalThis as { TP27?: Test }).TP27 ?? workerData) as Test;
const EMITTER = TEST.emitter && createEmitter(TEST.emitter);
const count = (what: number): void => void Atomics.add(TEST.count, what, 1);
/** f, behind a function that hands its parameter k to \`seen\` first. All types are i64. */
function tap(f: unknown, params: number, results: number, k: number, seen: (v: bigint) => void): unknown {
	const i64s = (n: number) => [n, ...new Array<number>(n).fill(0x7e)];
	const section = (id: number, ...b: number[]) => [id, b.length, ...b];
	const gets = Array.from({ length: params }, (_, i) => [0x20, i]).flat();
	const body = [0, 0x20, k, 0x10, 0, ...gets, 0x10, 1, 0x0b];
	return new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
		...section(1, 2, 0x60, ...i64s(params), ...i64s(results), 0x60, 1, 0x7e, 0),
		...section(2, 2, 1, 97, 1, 98, 0, 1, 1, 97, 1, 99, 0, 0),
		...section(3, 1, 0), ...section(7, 1, 1, 102, 0, 2), ...section(10, 1, body.length, ...body)])),
		{ a: { b: seen, c: f as WebAssembly.ExportValue } }).exports.f;
}

export class JitHost {
	#tapped = new Set<number>();
	/** Modules under way, by slot, as adapter.mjs has them. */
	#jobs = new Map<number, object>();
	#late: Uint8Array | undefined;
	#later(ptr: number, len: number, slot: number, flags: number): number {
		const dice = Math.random() * 100;
		if (dice < TEST.refused || this.#jobs.size === 128) return (count(2), -1);
		const bytes = new Uint8Array(this.#opts.memory().buffer, ptr, len).slice(), job = {};
		this.#jobs.set(slot, job);
		if (dice < TEST.refused + TEST.lost) return (count(3), 0);
		setTimeout(() => {
			if (this.#jobs.get(slot) !== job) return; // the slot was freed, or has a newer one
			this.#jobs.delete(slot);
			this.#late = bytes;
			this.compile(ptr, len, slot, flags);
			this.#late = undefined;
			count(4);
		}, Math.random() * TEST.late);
		return 0;
	}
`;
const patches={
  'core/jit.ts':[
    ['export class JitHost {\n',helpers],
    ['\t\tthis.#buf = undefined;\n\t}',`\t\tthis.#buf = undefined;
\t\t// kw_user_mode() calls user_mode_loop() through the table.
\t\tconst table = this.#table!;
\t\tfor (let i = 1; i < Number(table.length); i++) {
\t\t\tconst f = table.get(i) as { name: string } | null;
\t\t\tif (f?.name === String(TEST.loop)) table.set(i, tap(f, 1, 0, 0, () => count(1)));
\t\t}
\t}`],
    ['slot: number, flags = 0): number {\n',`slot: number, flags = 0): number {
\t\tif (!this.#tapped.has(slot)) {
\t\t\t// The slot's stub. A poll looks at it with cpu = 0.
\t\t\tthis.#tapped.add(slot);
\t\t\tthis.#table!.set(slot, tap(this.#table!.get(slot), 4, 1, 1, (cpu) => { if (cpu) count(0); }));
\t\t}
\t\tif (TEST.late && !this.#late) return this.#later(Number(ptr), Number(len), slot, flags);
`],
    ['\t\t\tconst view = new Uint8Array(mem.buffer, p, n);\n',`\t\t\tlet view = this.#late ?? new Uint8Array(mem.buffer, p, n);
\t\t\tif (flags & 4) view = EMITTER!.toModule(view.slice());
`],
    // Real code: only the first entry matters. A poll looks at this with cpu = 0, too.
    ['\t\t\ttable.set(idx, f);\n',`\t\t\ttable.set(idx, tap(f, 4, 1, 1, (cpu) => { if (cpu) { count(5); table.set(idx, f); } }));\n`],
    ['\t\t\tconst orig = this.#saved.get(slot);\n',`\t\t\tif (this.#jobs.delete(slot) && !this.#saved.has(slot)) return;
\t\t\tconst orig = this.#saved.get(slot);
`],
    ['return CAP_AVAILABLE | ','return (EMITTER ? 2048 : 0) | CAP_AVAILABLE | '],
  ],
  'core/kernel.ts':[['\t\tthis.jit.attach(ex);\n',`\t\tthis.jit.attach(ex);
\t\t(globalThis as { TP27_START?: (m: WebAssembly.Memory, a: typeof addr) => void }).TP27_START!(this.memory, addr);
`]],
  'node/cpu.ts':[['new URL("./cpu-entry.ts", import.meta.url)','new URL("./cpu-entry.ts", import.meta.url), { workerData: (globalThis as { TP27?: object }).TP27 }']],
};
function patchedSdk(){
  const from=['vendor/js','js'].map(dir=>fileURLToPath(new URL(dir,import.meta.url))).find(dir=>existsSync(join(dir,'node.ts')));
  const dir=mkdtempSync(join(tmpdir(),'tp27-smp-'));
  after(()=>rmSync(dir,{recursive:true}));
  cpSync(from,dir,{recursive:true,verbatimSymlinks:true});
  for(const [file,edits] of Object.entries(patches)){
    let source=readFileSync(join(dir,file),'utf8');
    for(const [before,then] of edits){
      assert.equal(source.split(before).length,2,`Review ${file}: ${before}`);
      source=source.replace(before,()=>then);
    }
    writeFileSync(join(dir,file),source);
  }
  return dir;
}

// ---- One boot, in a process of its own ---------------------------------------------------------------
/** The index of a function, from the module's name section. */
function indexOf(module,name){
  const b=Buffer.from(WebAssembly.Module.customSections(module,'name')[0]);
  let p=0;
  const uleb=()=>{let v=0,s=0,c;do{c=b[p++];v|=(c&127)<<s;s+=7;}while(c&128);return v;};
  while(p<b.length){
    const id=b[p++],end=uleb()+p;
    if(id===1)for(let n=uleb();n;n--){
      const index=uleb(),length=uleb();
      if(b.toString('utf8',p,p+=length)===name)return index;
    }
    p=end;
  }
  throw Error('No function '+name);
}
/** An initramfs with /init and the console that the kernel opens for it. */
function initramfs(init){
  const pad=b=>Buffer.concat([b,Buffer.alloc(-b.length&3)]);
  const entry=(name,mode,data=Buffer.alloc(0),...device)=>{
    const [major=0,minor=0]=device;
    const head=[1,mode,0,0,1,0,data.length,0,0,major,minor,name.length+1,0].map(n=>n.toString(16).padStart(8,'0')).join('');
    return Buffer.concat([pad(Buffer.from('070701'+head+name+'\0')),pad(data)]);
  };
  return Buffer.concat([entry('dev',0o40755),entry('dev/console',0o20600,undefined,5,1),entry('init',0o100755,init),entry('TRAILER!!!',0)]);
}
async function boot({sdk,kernel,init,emitter,late=0,lost=0,refused=0,ring=true,words={}}){
  const module=new WebAssembly.Module(readFileSync(kernel));
  const count=new Int32Array(new SharedArrayBuffer(24));
  globalThis.TP27={count,late,lost,refused,loop:indexOf(module,'user_mode_loop'),emitter:emitter&&new WebAssembly.Module(readFileSync(emitter))};
  let memory,at;
  globalThis.TP27_START=({buffer},address)=>{
    memory=new Int32Array(buffer);at=name=>address(name)>>>2;
    words={tp_jit_threshold:16384,tp_jit_thresh_ui:16384,tp_yield_us:1000,tp_yield_bg_us:1000,tp_yield_cpu0_us:1000,...words};
    for(const name in words)memory[at(name)]=words[name];
  };
  // Bit 16 of CPU 1's doorbell, and its interrupt.
  const doorbell=()=>{
    const bell=at('tp_jit_ready')+1,interrupts=memory[bell+16]>>>2;
    Atomics.or(memory,bell,16);
    Atomics.or(memory,interrupts,1<<27);
    Atomics.notify(memory,interrupts);
  };
  let out='';
  const calls={}; // of user_mode_loop() until PID 1 printed the mark
  const {createKernel}=await import(pathToFileURL(join(sdk,'node.ts')));
  const vm=await createKernel({
    kernel:module,cpus:4,memoryMiB:512,initrd:initramfs(readFileSync(init)),
    cmdline:'console=hvc0 rdinit=/init loglevel=4',log:line=>{out+=`[host] ${line}\n`;},
    onOutput(bytes){
      out+=new TextDecoder().decode(bytes).replaceAll('\r','');
      for(const mark of ['RING','RANG','SET'])if(!(mark in calls)&&out.includes(mark+'\n')){
        calls[mark]=count[1];
        if(mark==='RING'&&ring)doorbell();
      }
    },
  });
  const code=await Promise.race([vm.exited.then(x=>x.code),new Promise(r=>setTimeout(r,50000,'no end'))]);
  const [stubs,,refusals,losses,installed,entered]=count;
  process.stdout.write(JSON.stringify({code,out,calls,stubs,refused:refusals,lost:losses,late:installed,entered}),()=>process.exit());
}

if(process.env.TP27_BOOT)await boot(JSON.parse(process.env.TP27_BOOT));
else{
  const [kernel,init,emitter]=process.argv.slice(2);
  const skip=!init&&'needs a kernel and test-v27-smp.c: see the top of this file';
  const sdk=skip||patchedSdk();
  const lossy={late:30,lost:3,refused:8};
  const cases={
    'in the call':{ring:false},
    'late and in any order':{late:30},
    'late, some lost, some refused':lossy,
    'the same in module format v2':{...lossy,env:{KW_JIT_V2:'1'}},
    'the same without chaining':{...lossy,env:{KW_JIT_CHAIN:'0'}},
    'the same with page batches':{...lossy,words:{tp_page_heat_thresh:8192}},
    'the same, emitted off the CPU':{...lossy,emitter},
  };
  test('modules installed',{skip,concurrency:3},async t=>{
    await Promise.all(Object.entries(cases).map(([name,{env,...options}])=>t.test(name,{skip:'emitter' in options&&!emitter&&'needs jit-emitter.wasm'},async()=>{
      const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url)],
        {env:{...process.env,...env,TP27_BOOT:JSON.stringify({sdk,kernel,init,...options})},timeout:90000,maxBuffer:1<<24});
      const {code,out,calls,...counted}=JSON.parse(stdout);
      const lines=start=>out.split('\n').filter(line=>line.startsWith(start)).join('\n');
      assert.equal(code,0,out);
      assert.equal(lines('R '),computed);
      assert.equal(counted.stubs,0);
      // Two thirds with a poll after each yield, a sixth without.
      assert(counted.entered>counted.late/3,JSON.stringify(counted));
      for(const what of ['late','lost','refused'])assert.equal(counted[what]>0,!!options[what],what+' '+counted[what]);
      assert.equal(lines('P '),`P kw_shared_fast 4294967295\nP kw_admit 65536\nP kw_shared_fast 32768\nP kw_admit 0\nP kw_reenter 77`);
      // Three spinning tasks, each on a CPU of its own.
      if(options.ring===false)assert.equal(calls.RANG,calls.RING);
      else assert(calls.RANG>=calls.RING+3,JSON.stringify(calls));
      assert(calls.SET>=calls.RANG+3,JSON.stringify(calls));
      assert.equal(lines('E '),'E sleeper slept');
      console.log(`  ${name}: ${JSON.stringify(counted)} ${JSON.stringify(calls)}`);
    })));
  });
}
