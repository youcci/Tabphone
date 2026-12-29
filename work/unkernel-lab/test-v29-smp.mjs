// SPDX-License-Identifier: AGPL-3.0-only
// kw-v29-linux.py in a real kernel: Linux on four CPUs in Node. The tests of test-v27-smp.mjs first, on this kernel,
// then: its ABI and its barriers, processes and wakeups that cross CPUs, a CPU that a real-time task keeps busy, one
// system call that takes long, and a snapshot resumed twice.
//   gcc -O2 -static -pthread test-v27-smp.c -o init    (on aarch64 Linux, e.g. in the build container)
//   node test-v29-smp.mjs <vmlinux32.wasm> <init> [<jit-emitter.wasm> of the same engine]
// The kernel has to be lowered with Binaryen 134.a or later. GUEST below is compiled here, with $CC or gcc. The SDK is
// vendor/js, or js.
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import './test-v27-smp.mjs';

/** PID 1: what its first argument says. */
const GUEST=String.raw`
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <spawn.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;
static double ms(clockid_t clock)
{
	struct timespec t;
	clock_gettime(clock, &t);
	return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
static void pin(int cpu)
{
	cpu_set_t s;
	CPU_ZERO(&s);
	CPU_SET(cpu, &s);
	sched_setaffinity(0, sizeof s, &s);
}

/* Each returns how many went wrong. */
static int forks(int n)
{
	int bad = 0, status;
	for (int i = 0; i < n; i++) {
		pid_t pid = fork();
		if (!pid) _exit(i & 127);
		if (waitpid(pid, &status, 0) != pid || status != (i & 127) << 8) bad++;
	}
	return bad;
}
static int spawns(int n)
{
	int bad = 0, status;
	pid_t pid;
	for (int i = 0; i < n; i++)
		if (posix_spawn(&pid, "/init", 0, 0, (char *[]){ "/init", "exit", 0 }, environ) ||
		    waitpid(pid, &status, 0) != pid || status != 7 << 8) bad++;
	return bad;
}
/* A lost wakeup hangs it. */
static int pingpong(int here, int there, int n)
{
	int a[2], b[2], status, v = 0;
	if (pipe(a) || pipe(b)) return 1;
	pid_t pid = fork();
	pin(pid ? here : there);
	if (!pid) {
		close(a[1]);
		while (read(a[0], &v, sizeof v) == sizeof v) {
			v++;
			if (write(b[1], &v, sizeof v) != sizeof v) _exit(1);
		}
		_exit(0);
	}
	for (int i = 0; i < n; i++)
		if (write(a[1], &v, sizeof v) != sizeof v || read(b[0], &v, sizeof v) != sizeof v) return 1;
	close(a[1]);
	return waitpid(pid, &status, 0) != pid || status || v != n;
}
static void processes(void)
{
	for (int round = 0; round < 3; round++) {
		double t = ms(CLOCK_MONOTONIC);
		int bad = forks(1000);
		double u = ms(CLOCK_MONOTONIC);
		bad += spawns(300);
		printf("T %.1f %.1f\nR alone %d\n", u - t, ms(CLOCK_MONOTONIC) - u, bad);
	}
	int bad = 0, status;
	for (int cpu = 0; cpu < 4; cpu++)
		if (!fork()) {
			pin(cpu);
			_exit(forks(400) + spawns(100) != 0);
		}
	for (int pair = 0; pair < 6; pair++)
		if (!fork()) _exit(pingpong(pair % 4, (pair + 1 + pair / 4) % 4, 3000));
	while (wait(&status) > 0) bad += status != 0;
	printf("R together %d\n", bad);
}

static _Atomic int stop;
static void *spin(void *p)
{
	pin(1);
	while (!stop) ;
	return p;
}
/* What a task of CPU 1 gets beside one that is SCHED_FIFO and never sleeps. */
static void realtime(void)
{
	pthread_t fair, fifo;
	clockid_t clock;
	pin(0);
	pthread_create(&fair, 0, spin, 0);
	pthread_create(&fifo, 0, spin, 0);
	pthread_getcpuclockid(fair, &clock);
	usleep(100000);
	pthread_setschedparam(fifo, SCHED_FIFO, &(struct sched_param){ .sched_priority = 10 });
	double t = ms(CLOCK_MONOTONIC), used = ms(clock);
	usleep(4000000);
	used = ms(clock) - used;
	printf("T %.1f %.1f\n", used, ms(CLOCK_MONOTONIC) - t);
	pthread_setschedparam(fifo, SCHED_OTHER, &(struct sched_param){ 0 });
	stop = 1;
	pthread_join(fair, 0);
	pthread_join(fifo, 0);
}

/* 256 MiB of random numbers in one system call, on CPU 0. */
static void longcall(void)
{
	static char buffer[1 << 20];
	struct iovec v[256];
	for (int i = 0; i < 256; i++) v[i] = (struct iovec){ buffer, sizeof buffer };
	mknod("/dev/urandom", S_IFCHR | 0600, makedev(1, 9));
	int fd = open("/dev/urandom", O_RDONLY);
	pin(0);
	printf("CALL\n");
	usleep(200000);
	double t = ms(CLOCK_MONOTONIC);
	ssize_t n = readv(fd, v, 256);
	printf("T %.1f %zd\n", ms(CLOCK_MONOTONIC) - t, n);
}

/* The boot ID, each time it is another one. For good: the host stops it. */
static void bootid(void)
{
	char last[64] = "", id[64] = "";
	for (;; usleep(20000)) {
		int fd = open("/proc/sys/kernel/random/boot_id", O_RDONLY);
		if (read(fd, id, 37) != 37) strcpy(id, "missing\n");
		close(fd);
		if (strcmp(id, last)) printf("ID %s", strcpy(last, id));
	}
}

int main(int argc, char **argv)
{
	const char *what = argc > 1 ? argv[1] : "";
	if (!strcmp(what, "exit")) return 7;
	setvbuf(stdout, 0, _IOLBF, 0);
	mkdir("/sys", 0755);
	mkdir("/proc", 0755);
	mount("sysfs", "/sys", "sysfs", 0, 0);
	mount("proc", "/proc", "proc", 0, 0);
	/* the other CPUs come up in CPU 0's first idle */
	for (int i = 0; i < 500 && sysconf(_SC_NPROCESSORS_ONLN) < 4; i++) usleep(10000);
	printf("CPUs %ld\n", sysconf(_SC_NPROCESSORS_ONLN));
	if (!strcmp(what, "processes")) processes();
	if (!strcmp(what, "realtime")) realtime();
	if (!strcmp(what, "longcall")) longcall();
	if (!strcmp(what, "bootid")) bootid();
	printf("DONE\n");
	usleep(200000);
	reboot(RB_POWER_OFF);
	return 1;
}
`;

const [kernel,init]=process.argv.slice(2);
const bytes=kernel&&readFileSync(kernel);
const module=bytes&&new WebAssembly.Module(bytes);
let guest;
function compile(){
  const dir=mkdtempSync(join(tmpdir(),'tp29-smp-'));
  after(()=>rmSync(dir,{recursive:true}));
  writeFileSync(join(dir,'guest.c'),GUEST);
  execFileSync(process.env.CC??'gcc',['-O2','-static','-pthread',join(dir,'guest.c'),'-o',join(dir,'guest')],{stdio:'inherit'});
  return readFileSync(join(dir,'guest'));
}
/** An initramfs with /init and the console that the kernel opens for it (as test-v27-smp.mjs). */
function initramfs(data){
  const pad=b=>Buffer.concat([b,Buffer.alloc(-b.length&3)]);
  const entry=(name,mode,data=Buffer.alloc(0),major=0,minor=0)=>{
    const head=[1,mode,0,0,1,0,data.length,0,0,major,minor,name.length+1,0].map(n=>n.toString(16).padStart(8,'0')).join('');
    return Buffer.concat([pad(Buffer.from('070701'+head+name+'\0')),pad(data)]);
  };
  return Buffer.concat([entry('dev',0o40755),entry('dev/console',0o20600,undefined,5,1),entry('init',0o100755,data),entry('TRAILER!!!',0)]);
}
/** Boots `what`, or resumes a snapshot. */
async function boot(what,restore){
  const js=['vendor/js','js'].map(dir=>new URL(dir+'/node.ts',import.meta.url)).find(url=>existsSync(fileURLToPath(url)));
  const {createKernel}=await import(js);
  guest??=compile();
  const waits=[];
  const guestOf={
    out:'',
    /** Resolves with the match once the console shows it. */
    until(pattern,ms=60000){
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error(`No ${pattern} in ${ms} ms:\n${guestOf.out}`)),ms);
        waits.push(()=>{
          const match=guestOf.out.match(pattern);
          if(match){clearTimeout(timer);resolve(match);}
          return match;
        });
        waits.at(-1)()&&waits.pop();
      });
    },
  };
  const text=new TextDecoder();
  guestOf.vm=await createKernel({
    kernel:module,cpus:4,memoryMiB:512,log:line=>{guestOf.out+=`[host] ${line}\n`;},
    ...restore?{restore}:{initrd:initramfs(guest),cmdline:`console=hvc0 rdinit=/init loglevel=4 -- ${what}`},
    onOutput(chunk){
      guestOf.out+=text.decode(chunk).replaceAll('\r','');
      for(let i=waits.length;i--;)if(waits[i]())waits.splice(i,1);
    },
  });
  return guestOf;
}
const lines=(out,start)=>out.split('\n').filter(line=>line.startsWith(start));

test('the ABI: 80 imports, 20 exports',{skip:!module},()=>{
  assert.equal(WebAssembly.Module.imports(module).length,80);
  assert.equal(WebAssembly.Module.exports(module).length,20);
});

test('the barriers are in the lowered kernel',{skip:!module},()=>{
  // i32.const 0; i32.atomic.store offset=24, then at once an i32.atomic.load offset=24 whose value is dropped.
  const store=Buffer.from('4100fe170218','hex'),load=Buffer.from('fe1002181a','hex');
  let full=0;
  for(let at=bytes.indexOf(store);at>=0;at=bytes.indexOf(store,at+1))if(bytes.subarray(at+6,at+20).includes(load))full++;
  console.log(`  ${full} full barriers`);
  assert(full>1000,`${full} full barriers`);
});

const skip=!init&&'needs a kernel and test-v27-smp.c: see the top of this file';

test('processes and wakeups across CPUs',{skip,timeout:180000},async()=>{
  const {out}=await boot('processes').then(async g=>(await g.until(/DONE\n/,150000),await g.vm.exited,g));
  assert.deepEqual(lines(out,'CPUs '),['CPUs 4']);
  assert.deepEqual(lines(out,'R '),['R alone 0','R alone 0','R alone 0','R together 0'],out);
  const best=[0,1].map(i=>Math.min(...lines(out,'T ').map(line=>+line.split(' ')[1+i])));
  console.log(`  1000 forks ${best[0]} ms, 300 spawns ${best[1]} ms`);
});

test('a real-time task that never sleeps leaves the others of its CPU a share',{skip,timeout:60000},async()=>{
  const {out}=await boot('realtime').then(async g=>(await g.until(/DONE\n/),await g.vm.exited,g));
  const [used,time]=out.match(/T ([\d.]+) ([\d.]+)/).slice(1).map(Number);
  console.log(`  ${used} of ${time} ms`);
  // The server's 50 ms of each second, from the end of the first one on.
  assert(used>=90&&used<time/8,`${used} of ${time} ms`);
});

test('a long system call on CPU 0 leaves the host its event loop',{skip,timeout:120000},async()=>{
  const g=await boot('longcall');
  await g.until(/CALL\n/);
  let last=performance.now(),longest=0,turns=0,watching=true;
  const turn=()=>{
    const now=performance.now();
    longest=Math.max(longest,now-last);last=now;turns++;
    if(watching)setTimeout(turn,1);
  };
  setTimeout(turn,1);
  const [,ms,read]=(await g.until(/T ([\d.]+) (-?\d+)\n/)).map(Number);
  watching=false;
  await g.vm.exited;
  console.log(`  ${read>>20} MiB in ${ms} ms, longest gap ${longest.toFixed(0)} ms, ${turns} turns`);
  assert.equal(read,256<<20);
  assert(ms>200,`The call was too short to tell: ${ms} ms`);
  assert(longest<Math.min(150,ms/2),`${longest} of ${ms} ms`);
});

test('each resume of a snapshot has a boot ID of its own',{skip,timeout:120000},async()=>{
  const uuid=/ID ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\n/;
  const first=await boot('bootid'),ids=[(await first.until(uuid))[1]];
  await new Promise(r=>setTimeout(r,500));
  assert.equal(lines(first.out,'ID ').length,1,'It has to stay the same in one boot');
  const snapshot=await first.vm.snapshot({stop:true});
  for(let i=0;i<2;i++){
    const g=await boot('',snapshot);
    ids.push((await g.until(uuid,20000))[1]);
    await new Promise(r=>setTimeout(r,500));
    assert.equal(lines(g.out,'ID ').length,1,g.out);
    await g.vm.stop();
  }
  assert.equal(new Set(ids).size,3,ids.join());
});
