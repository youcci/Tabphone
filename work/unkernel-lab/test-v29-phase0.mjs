// SPDX-License-Identifier: AGPL-3.0-only
// Node fixtures only. KWEMU_SOURCE points to an unmodified pinned checkout.
// Set ZIG to a Zig 0.16 executable to also run the generated predicate probe.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {inflateSync} from 'node:zlib';
import {benchOptions, classifyStopwatchFace, swipeAnalog, iosCadenceNote, v27Stats, v27Delta, decodeJitFp,
  statsBundle, profileBundle, gesturePhase, stallGaps, cdpSamples, diagnostics} from './bench-fps-v29.mjs';
import {v26Stats, summarizeWindow} from './bench-fps-v27.mjs';

const here = fileURLToPath(new URL('.',import.meta.url));
const vendor = resolve(process.env.KWEMU_SOURCE || join(here,'vendor'));
const scratch = t => {
  const dir = mkdtempSync(join(tmpdir(),'tabphone-v29-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
};

test('stall mode enables tracing while retaining v27 validation and settings',() => {
  assert.equal(benchOptions().frameTrace,false);
  assert.equal(benchOptions(['--frame-trace']).stallProfile,false);
  assert.ok(benchOptions([],{LAB_STALL_PROFILE:'1'}).frameTrace);
  const o = benchOptions(['--stall-profile','--warm-opfs','--intra-period-ms=2600']);
  assert.ok(o.stallProfile && o.frameTrace && o.warmOpfs);
  assert.equal(o.intraPeriodMs,2600);
  assert.throws(() => benchOptions(['--stall-profile','--unknown']),/Unknown/);
  assert.throws(() => benchOptions(['--instant-boot','--warm-opfs']),/separately/);
  assert.equal(iosCadenceNote,'iOS MobileTimerSupport CADisplayLink setFrameInterval:2 (30 Hz cap)');
});

// The two checked clips are non-interlaced RGB8 PNGs. Decode scanlines
// with Node alone so this test works without a browser or lab dependencies.
function screenshot(file) {
  const png = readFileSync(file);
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.deepEqual([...png.subarray(24,29)],[8,2,0,0,0]);
  const chunks = [];
  for (let i=8;i<png.length;) {
    const n = png.readUInt32BE(i);
    if (png.toString('ascii',i+4,i+8)==='IDAT') chunks.push(png.subarray(i+8,i+8+n));
    i += n+12;
  }
  const bytes = inflateSync(Buffer.concat(chunks));
  const data = new Uint8Array(width*height*4);
  let p = 0;
  for (let y=0;y<height;y++) {
    const filter = bytes[p++];
    assert.ok(filter<=4);
    for (let x=0;x<width;x++) {
      const i = (y*width+x)*4;
      for (let k=i;k<i+3;k++) {
        const a = x ? data[k-4] : 0, b = y ? data[k-4*width] : 0, c = x && y ? data[k-4*width-4] : 0;
        const pa = Math.abs(b-c), pb = Math.abs(a-c), pc = Math.abs(a+b-2*c);
        const paeth = pa<=pb && pa<=pc ? a : pb<=pc ? b : c;
        data[k] = bytes[p++]+[0,a,b,(a+b)>>1,paeth][filter];
      }
      data[i+3] = 255;
    }
  }
  assert.equal(p,bytes.length);
  return {width,height,data};
}

function swapDots({data,width}) {
  for (let y=329;y<=339;y++) for (let x=139;x<149;x++) for (let c=0;c<4;c++) {
    const i = 4*(y*width+x)+c;
    [data[i],data[i+52]] = [data[i+52],data[i]];
  }
}

test('the v28 purported analog image is Digital and changing its dot alone cannot pass',() => {
  const clip = screenshot(resolve(here,'../../outputs/Tabphone-v28-screenshots/v28-23-stopwatch-offscreen.png'));
  assert.equal(classifyStopwatchFace(clip),'digital');
  swapDots(clip);
  assert.equal(classifyStopwatchFace(clip),'unknown');
  clip.data.fill(0);
  assert.equal(classifyStopwatchFace(clip),'unknown');
});
const analog = resolve(process.env.V29_ANALOG_SCREENSHOT ||
  join(here,'tmp/v27-paired/p2-v27/stopwatch-analog-offscreen.png'));
test('saved v27 Analog requires the dial and the second dot',
  {skip:!existsSync(analog) && 'optional v27 paired capture unavailable'},() => {
    const clip = screenshot(analog);
    assert.equal(classifyStopwatchFace(clip),'analog');
    swapDots(clip);
    assert.equal(classifyStopwatchFace(clip),'unknown');
    swapDots(clip);
    clip.data.fill(0,0,4*clip.width*260);
    assert.equal(classifyStopwatchFace(clip),'unknown');
  });
test('swipes settle before verification, with a hard failure after three attempts',async () => {
  const order = [], faces = ['digital','unknown','analog'];
  const page = {waitForTimeout(ms) { order.push(ms); }};
  const read = () => { order.push('read'); return faces.shift() ?? 'digital'; };
  const drag = () => { order.push('swipe'); };
  assert.equal(await swipeAnalog(page,read,drag),3);
  assert.deepEqual(order,Array(3).fill(['swipe',2200,'read']).flat());
  order.length = 0;
  await assert.rejects(swipeAnalog(page,read,drag),/three swipes/);
  assert.equal(order.length,9);
});

const hb = 205;
function row(n=0) {
  const words = Array(1269).fill(0);
  words[hb+170] = 2701;
  words[hb+179] = 2901;
  words[hb+164] = n;
  words[397+6] = 3*n;
  words[397+7] = 50*n;
  words[hb+172] = 2*n;
  for (let i=0;i<6;i++) words[hb+173+i] = (i+1)*n;
  return {icount:n*1000,words};
}
const packed = (signature,count) => (signature>>>10)*2**31+count;
const snap = (...kwemuCpus) => v27Stats({kwemuCpus});
test('LABCPU serializes both ABIs and refuses a stale kernel',() => {
  const data = {kwemuCpus:[row(4),null,row(6)]};
  data.kwemuCpus[0].words[111] = 100;
  const source = statsBundle('function cpuCounters(){return {};}');
  const cpu = runInNewContext(source+'\ncpuCounters(data)',{data});
  assert.deepEqual(JSON.parse(JSON.stringify(cpu.v26stats)),v26Stats(data));
  assert.equal(cpu.v26stats.remainingHeatLog2[0],100);
  assert.equal(cpu.v27stats.dropLoss,30);
  assert.equal(cpu.v27stats.bFarCalls,20);
  assert.equal(cpu.v27stats.objcFuseHits.objc_msgSend,10);
  assert.equal(cpu.v27stats.objcFuseFallbacks.objc_release,60);
  assert.equal(cpu.v27stats.jitFpSlots[0].length,32);
  assert.equal(cpu.v27stats.jitFpSlots[1],null);
  assert.equal(v27Stats({}),null);
  data.kwemuCpus[2].words[hb+179] = 0;
  assert.throws(() => v27Stats(data),/layout/);
  assert.throws(() => v27Stats({kwemuCpus:[{words:[]}]}),/layout/);
  assert.throws(() => statsBundle(''),/LABCPU/);
});

test('decode 53-bit entries and subtract consecutive per-CPU slots before sorting',() => {
  assert.equal(decodeJitFp(0),null);
  assert.deepEqual(decodeJitFp(Number.MAX_SAFE_INTEGER),{signature:'0xfffffc00',count:0x7fffffff});
  assert.throws(() => decodeJitFp(2**53),/Invalid/);
  const a = row(10), b = row(10), c = row(18), d = row(15), e = row(22), f = row(17);
  for (const [r,count] of [[a,10],[c,18]]) r.words[11+120] = packed(0x4e20d400,count);
  for (const [r,count] of [[b,10],[d,15],[f,17]]) r.words[hb+159] = packed(0x4e20d400,count);
  e.words[11+120] = packed(0x1e612000,3); // new key, one unsampled hit
  const delta = v27Delta([snap(a,b),snap(c,d),snap(e,f)]);
  assert.deepEqual(delta.jitFpOpcodes,[{signature:'0x4e20d400',count:15},{signature:'0x1e612000',count:3}]);
  assert.equal(delta.jitFp,19);
  assert.equal(delta.jitFpOutsideTop32,1);
  assert.equal(delta.bFarCalls,38);
  assert.equal(delta.dropLoss,57);
  assert.deepEqual(delta.objcFuseHits,{objc_msgSend:19,objc_retain:38,objc_release:57});
  assert.deepEqual(delta.objcFuseFallbacks,{objc_msgSend:76,objc_retain:95,objc_release:114});
  assert.equal(v27Delta([snap(a),snap(b,d)]),null);
  assert.equal(v27Delta([snap(c),snap(a)]),null);
  assert.equal(v27Delta([snap(a,null),snap(null,b)]),null);
  const both = [row(1000),row(1000)];
  both.forEach((r,cpu) => {
    for (let i=0;i<32;i++) r.words[i<16 ? 131+i : hb+144+i-16] = packed((i+1+32*cpu)<<10,i+1);
  });
  const top = v27Delta([snap(row(),row()),snap(...both)]).jitFpOpcodes;
  assert.equal(top.length,32);
  assert.equal(top[0].count,32);
  assert.equal(top.at(-1).count,17);
});

test('stalls use exact boundaries, real turns and successful installs, including edge gaps',() => {
  const pointerSamples = [[1,0,20,0],[3,1,1,0],[5,1,20,0],[9,1,1,0],[10,2],
    [20,0,100,0],[90,1,10,0],[160,1,95,0],[161,1,95,0],[233,1,10,0],[300,1,100,0],
    [380,1,10,0],[457,1,99,0],[600,2]];
  assert.deepEqual(gesturePhase(pointerSamples,145,410),{turns:[90,160,233,300,380],origins:[160,300]});
  const events = [
    {kind:'input.write',atMs:149.999},{kind:'input.write',atMs:150},{kind:'input.write',atMs:151},
    {kind:'guest.submit',atMs:152},{kind:'scanout.stage',atMs:159},{kind:'scanout.unstaged',atMs:173},
    {kind:'scanout.hardware',atMs:178},{kind:'jit.request',atMs:181},
    {kind:'jit.install',atMs:182,installed:0,batchSize:48},{kind:'jit.install',atMs:183,installed:6,batchSize:7},
    {kind:'scanout.unstaged',atMs:300},
  ];
  const win = summarizeWindow([150,300,449.999],100,600);
  const gaps = stallGaps(win,{events,pointerSamples});
  assert.equal(gaps.length,2);
  assert.deepEqual(gaps[0],{startMs:150,endMs:300,durationMs:150,msFromOrigin:-10,msFromReversal:-10,
    inputWrites:2,guestSubmits:1,stagedImages:1,unstagedPresents:1,hardwarePresents:1,jitRequests:1,jitInstalls:6});
  assert.equal(gaps[1].startMs,449.999);
  assert.equal(gaps[1].endMs,600);
  assert.equal(gaps[1].msFromOrigin,449.999-300);
  const [whole] = stallGaps(summarizeWindow([],23,1223));
  assert.equal(whole.durationMs,1200);
  assert.equal(whole.msFromOrigin,null);
  assert.equal(stallGaps(summarizeWindow([173],23,201))[0].durationMs,150);
});

test('only fully contained kw_prof batches and in-gap CDP self samples contribute',() => {
  const row = {cpu:3,process:'Preferences',pc:'0x1234',blockPc:'0x1200',tier:'decoded',component:'drawing'};
  const batch = (started,at,process) => ({started,at,rows:[{...row,process}]});
  const profile = [batch(1099,1120,'early'),batch(1100,1121,'Preferences'),batch(1150,1180,'Preferences'),
    batch(1230,1250,'boundary'),batch(1240,1310,'late'),{at:1130,totals:{user:1000}}];
  const samples = cdpSamples({startTime:5_000_000,samples:[1,2,2,1],timeDeltas:[99999,1,149999,1]},5);
  const nodes = [1,2].map(id => ({id,hitCount:900,callFrame:{functionName:id===1?'outside':'kw_run',url:'wasm://private'}}));
  const [gap] = stallGaps(summarizeWindow([],100,250),{timeOrigin:1000,profile,workers:[{worker:'cpu-3',nodes,samples}]});
  assert.equal(gap.guest.samples,2);
  assert.deepEqual(gap.guest.topPCs,[{...row,count:2}]);
  assert.deepEqual(gap.guest.components,{drawing:2});
  assert.deepEqual(gap.guest.cpus,{3:2});
  assert.equal(gap.workers[0].samples,2);
  assert.equal(Object.keys(gap.workers[0].leaves).length,1);
  assert.doesNotMatch(JSON.stringify(gap),/private|early|late|boundary|outside/);
});

test('the recorder keeps cold and warm samples separate and publishes the 30 Hz alias',async t => {
  const dir = scratch(t), page = new EventEmitter();
  t.mock.method(console,'log',() => {});
  const timeOrigin = 100000;
  const events = [{kind:'guest.submit',atMs:10},{kind:'scanout.unstaged',atMs:310}];
  page.evaluate = async (_,previous) => previous === undefined
    ? {timeOrigin,frames:[],pointerSamples:[]}
    : JSON.stringify({timeOrigin,capacity:16,total:2,events:previous ? [] : events});
  const diag = diagnostics(page,benchOptions(['--stall-profile']),dir);
  const log = line => page.emit('console',{text:() => line,type:() => 'log'});
  const counters = runInNewContext(statsBundle('function cpuCounters(){return {};}')+'\ncpuCounters');
  for (const [at,n] of [[0,0],[200,5],[300,11],[500,20],[600,100]]) {
    const r = row(n);
    if (n) r.words[131] = packed(0x4e20d400,n);
    log('LABCPU '+JSON.stringify({at:timeOrigin+at,cpu:counters({kwemuCpus:[r]})}));
  }
  diag.collect(true);
  log('LABGAP '+JSON.stringify({started:timeOrigin+40,at:timeOrigin+70,rows:[{cpu:2,process:'Preferences'}]}));
  const result = {};
  await diag.drain();
  await diag.finish(result,{
    settingsScrollCold5s:{startMs:0,endMs:300},settingsScrollWarm5s:{startMs:300,endMs:600},
    stopwatchAnalog30Hz:{startMs:601,endMs:901,face:'analog'},
  },true,true);
  const cold = result.settingsScrollCold5s, warm = result.settingsScrollWarm5s;
  assert.equal(cold.v26stats.jitFp,5);
  assert.deepEqual(cold.cpuSpanMs,[0,200]);
  assert.equal(warm.v27stats.jitFpOpcodes[0].count,9);
  assert.equal(cold.stallProfile[0].guest.samples,1);
  assert.equal(warm.stallProfile[0].guest.samples,0);
  assert.equal(cold.stallProfile[0].guestSubmits,1);
  assert.equal(warm.stallProfile[0].unstagedPresents,1);
  assert.equal(result.traceDropped,0);
  assert.equal(result.stopwatchAnalog30Hz,result.stopwatchAnalog60Hz);
  assert.equal(result.iosCadenceNote,iosCadenceNote);
  assert.equal(JSON.parse(readFileSync(join(dir,result.guestProfile),'utf8')).rows[0].cpu,2);
});

test('worker hook brackets each SDK drain, retaining exact PCs and vCPU without paths',() => {
  const source = `
    const KIND_KERNEL=2,KIND_IDLE=3,S_CPU=32,S_PC=0,TIERS=['none','compiled'],R_TAIL=32;
    const dv = new DataView(new ArrayBuffer(64));
    dv.setUint16(32,9,true);
    dv.setBigUint64(0,0xffff123456788765n,true);
    const probe = {
      drain() {
        const k = true;
        if (!k || this.tEnd) return;
        for (let i=0;i<1;i++) {
          const s=0, kind=1, comm="SpringBoard", user=true, tier=1, at=0x10000n;
          const path="/tmp/ikernel",off=0n,proc=undefined;
          const pc = dv.getBigUint64(s + S_PC, true);
          const where = proc === undefined ? path : "";
          const r=16,tail=0;
          if (false) throw Error();
          else dv.setUint32(r + R_TAIL, tail, true);
    }
      }
    };
  `;
  let time = 0;
  const logs = [];
  runInNewContext(profileBundle(source)+'\nprobe.drain(); probe.drain();',{
    performance:{timeOrigin:1000,now:() => ++time},console:{log:s => logs.push(s)}});
  assert.equal(logs.length,1);
  const batch = JSON.parse(logs[0].slice(7));
  assert.deepEqual(batch,{started:1001,at:1003,rows:[{cpu:9,process:'SpringBoard',tier:'compiled',
    pc:'0xffff123456788765',blockPc:'0x10000',component:'Carryseed'}]});
  assert.throws(() => profileBundle(''),/Review kw_prof/);
});

// Run the actual generated Zig functions against a tiny three-member
// region. No Wasm runtime, qemu or guest boot is involved.
function probe(dir,branch,op,leaf) {
  const part = (text,from,to) => {
    const start = text.indexOf(from), end = text.indexOf(to,start);
    assert.ok(start>=0 && end>start,from);
    return text.slice(start,end);
  };
  const code = `
const std = @import("std");
const Op = struct {
    h: enum { bl, blr, bl_f, ${leaf ? 'b_far,' : ''} generic, nop } = .nop,
    imm: u64 = 0, a: u8 = 0, d: u8 = 0, e: u8 = 0, displacement: u32 = 0,
    fn aux(o: Op) u32 { return o.displacement; }
};
const Block = struct { pc: u64, end_pc: u64, op: Op };
const Region = struct {
    cpu: u8 = 0, n: usize = 3, op: Op,
    fn block(rg: *const Region, i: usize) Block {
        return .{ .pc=0x1000+i*4, .end_pc=0x1004+i*4, .op=if (i==0) rg.op else .{} };
    }
    fn memberAt(_: *const Region, pc: u64) ?usize {
        return if (pc>=0x1000 and pc<=0x1008 and pc%4==0) @intCast((pc-0x1000)/4) else null;
    }
};
const jit = struct { fn ops(_: u8,b: Block) [1]Op { return .{b.op}; } };
const gen = struct {
    const Info = struct { kind: enum { pauth_br }, q: bool };
    fn decode(_: u32) ?Info { return null; }
};
${part(branch,'fn link(o: Op)','/// B.cond')}
${part(branch,'fn addSite(rg:', '/// The tier represents RET')}
test "return mask" {
    var rg = Region{ .op=.{ .h=.bl_f, .imm=0x1234, .d=8 } };
    try std.testing.expectEqual(5, returnSites(&rg));
    ${leaf ? `for ([_]u8{0, 0x20, 0x60, 1, 30, 30|0x80, 30|0x60}) |tag| {
        // Signed link displacement back from a different page.
        rg.op = .{ .h=.b_far, .a=tag, .imm=0x2000, .displacement=0xfffff004 };
        try std.testing.expectEqual(@as(u32,if ((tag & 31)==30) 3 else 1),returnSites(&rg));
    }` : ''}
}
const kwemu = struct {
    const Gx = struct { const base=100; const end=44; };
    const max_ops=192;
    const Stats = struct { op_hist: [192]u64 = @splat(0), jit: struct { hb: [192]u64 = @splat(0) } = .{} };
};
const tier = struct { const Ar = struct { const base=150; }; };
const tierCx = struct { const base=160; const fp_recent=20; const fp_hand=21; };
${part(op,'fn fpSlot(', '/// jitGeneric for the scalar')}
test "opcode accounting" {
    var s = kwemu.Stats{};
    countJitFp(&s, 0x4e22d420);
    countJitFp(&s, 0x4e29d443);
    try std.testing.expectEqual(@as(u64, 0x4e20d400 >> 10) << 31 | 2, s.op_hist[120]);
    countJitFp(&s, 0x1e604000);
    countJitFp(&s, 0x1e614000);
    try std.testing.expect(s.op_hist[121] != s.op_hist[122]);
    for (0..32) |i| countJitFp(&s, 0x1e200000 | @as(u32,@intCast(i)) << 16);
    try std.testing.expectEqual(1, s.op_hist[120] & 0x7fffffff);
    try std.testing.expect(s.jit.hb[159] != 0);
    try std.testing.expectEqual(0, s.op_hist[119] | s.op_hist[150] | s.jit.hb[143] | s.jit.hb[160]);
}
`;
  writeFileSync(join(dir,'probe.zig'),code);
  execFileSync(process.env.ZIG,['test','probe.zig'],{cwd:dir,stdio:'pipe'});
}

for (const leaf of [true,false]) test('composed v27 '+(leaf?'with fused leaves':'without leaves')+' accepts diagnostics and precise return sites',
  {skip:!existsSync(join(vendor,'src/emu/kwemu.zig')) && 'set KWEMU_SOURCE to the pinned checkout'},t => {
    const dir = scratch(t), tree = join(dir,'patched');
    for (const name of ['src','kernel','test','include','build.zig','build.zig.zon'])
      symlinkSync(join(vendor,name),join(dir,name));
    for (const name of readdirSync(here).filter(n => n.startsWith('kw-') || n==='jit-emitter.zig'))
      symlinkSync(join(here,name),join(dir,name));
    const env = {...process.env,KW_V26_SUPEROPS:'0',KW_V27_LEAF_INLINE:'1',KW_V27_OBJC_FUSE:leaf?'1':'0',
      KW_V27_PRECISE_INDIRECT:'1',KW_V27_SLIDE:'1',KW_V27_DENSITY_GATE:'0'};
    const patch = name => execFileSync('python3',['-B',name+'.py',tree],{cwd:dir,env,stdio:'pipe'});
    const read = path => readFileSync(join(tree,path),'utf8');
    for (const name of ['kw-v26-opt','kw-v26-baseline',...(leaf?['kw-v27-leaf']:[]),
      'kw-v27-policy','kw-v27-codegen','kw-v26-emitter']) patch(name);
    const branch = read('src/a64/jit/branch.zig');
    const sites = branch.slice(branch.indexOf('pub fn returnSites'),branch.indexOf('pub fn indirectMask'));
    assert.match(sites,/\.bl_f => addSite\(rg, &sites, link\(o\)\),/);
    if (leaf) assert.match(sites,/\.b_far => if \(\(o\.a & 31\) == 30\) addSite\(rg, &sites, link\(o\)\),/);
    else assert.doesNotMatch(branch,/\.b_far/);
    const abi = ['build.zig','include/kw_emu.h','src/a64/run.zig'];
    const before = abi.map(read);
    const imports = () => ['src/emu/kwemu.zig','src/emu/jitcore.zig','src/a64/opexec.zig','src/a64/jit/branch.zig']
      .flatMap(file => read(file).match(/extern "[^"]+" fn .+/g) ?? []);
    const functions = imports();
    patch('kw-v27-stats');
    assert.deepEqual(abi.map(read),before);
    assert.deepEqual(imports(),functions);
    const op = read('src/a64/opexec.zig'), tier = read('src/a64/tier.zig');
    assert.match(tier,/Cx\.version\] = 2701;/);
    assert.match(tier,/Cx\.v29_version\] = 2901;/);
    assert.match(tier,/pub const lost_drop = 6;/);
    assert.match(tier,/pub const base = 150;/);
    assert.match(tier,/pub const fp_base = 166;/);
    assert.match(read('src/emu/kwemu.zig'),/a64_tier\.axLost\(self, b, false\)/);
    assert.match(op,/if \(kwemu\.stats_on\) countJitFp\(&cp\.priv\.stats, inst\);/);
    assert.match(op,/stats\.op_hist\[120 \+ i\].*stats\.jit\.hb\[144 \+ i - 16\]/);
    if (leaf) {
      assert.match(op,/\.b_far => \{\s+if \(kwemu\.stats_on and \(o\[0\]\.a & 31\) == 30\)/);
      assert.match(op,/if \(done == 0\) tierCx\.objc_fallbacks else tierCx\.objc_hits/);
      assert.match(read('src/a64/jit/branch.zig'),/checkLeaves\(e, o, at\);\s+if \(kwemu\.stats_on and \(o\.a & 31\) == 30\) e\.statCx\(jc\.Cx\.b_far_calls\);/);
    } else assert.doesNotMatch(op,/\.b_far|objc\.run/);
    if (process.env.ZIG) probe(dir,branch,op,leaf);
  });
