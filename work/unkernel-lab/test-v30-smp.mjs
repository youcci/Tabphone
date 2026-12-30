// SPDX-License-Identifier: AGPL-3.0-only
// On aarch64 Linux, as for test-v29-smp.mjs:
//   gcc -O2 -static -pthread test-v27-smp.c -o init
//   node test-v30-smp.mjs vmlinux32.wasm init jit-emitter.wasm
import './test-v29-smp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Adapt the two move checks in pithings/unkernel #531. Snapshot with four
// active pairs, then continue *the same tasks* on a new four-CPU instance.
// The guest waits for the boot ID to change before counting a single cycle.
const guest=String.raw`
#define _GNU_SOURCE
#include <fcntl.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { N = 4, CYCLES = 500 };
static struct shared {
    _Atomic int phase;
    struct { _Atomic unsigned ready, calls, errors; _Atomic long since; } pair[N];
} *s;

static long ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
static void wake(int sig) { (void)sig; }
static void mover(int i, pid_t pid)
{
    unsigned r = i + 1;
    while (!s->pair[i].ready) sched_yield();
    while (s->phase < 2) {
        r = 1103515245 * r + 12345;
        cpu_set_t mask;
        CPU_ZERO(&mask);
        CPU_SET((r >> 16) % N, &mask);
        if (!s->phase) {
            // Race the return to pause() against the affinity change.
            if (kill(pid, SIGUSR1)) s->pair[i].errors++;
            for (volatile unsigned k = (r >> 8) % 3000; k; k--) {}
        }
        s->pair[i].since = ms();
        if (sched_setaffinity(pid, sizeof mask, &mask)) s->pair[i].errors++;
        s->pair[i].since = 0;
        s->pair[i].calls++;
    }
    _exit(0);
}
static void check(void)
{
    for (int i = 0; i < N; i++) {
        long t = s->pair[i].since;
        if (s->pair[i].errors || (t && ms() - t > 1000)) {
            printf("FAIL pair %d errors %u blocked %ld ms\n", i, s->pair[i].errors, t ? ms()-t : 0);
            for (;;) pause();
        }
    }
}
static void bootid(char *id)
{
    int fd = open("/proc/sys/kernel/random/boot_id", O_RDONLY);
    if (fd < 0 || read(fd, id, 36) != 36) abort();
    close(fd);
}
static unsigned done(void)
{
    unsigned n;
    int result;
    FILE *f = fopen("/proc/kwpark", "r");
    if (!f || fscanf(f, "requests %*u done %u result %d", &n, &result) != 2) abort();
    fclose(f);
    if (result) { printf("FAIL park %u result %d\n", n, result); abort(); }
    return n;
}
int main(void)
{
    pid_t sleeper[N], waker[N];
    char before[36], after[36];
    unsigned initial[N], count = 0;
    setvbuf(stdout, NULL, _IOLBF, 0);
    mkdir("/proc", 0755);
    mkdir("/sys", 0755);
    if (mount("proc", "/proc", "proc", 0, 0) || mount("sysfs", "/sys", "sysfs", 0, 0)) abort();
    while (sysconf(_SC_NPROCESSORS_ONLN) != N) usleep(10000);
    bootid(before);
    s = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
    if (s == MAP_FAILED) abort();
    for (int i = 0; i < N; i++) {
        if ((sleeper[i] = fork()) < 0) abort();
        if (!sleeper[i]) {
            signal(SIGUSR1, wake);
            s->pair[i].ready = 1;
            for (;;) pause();
        }
        if ((waker[i] = fork()) < 0) abort();
        if (!waker[i]) mover(i, sleeper[i]);
    }
    for (int i = 0; i < N; i++)
        while (s->pair[i].calls < 10) { check(); usleep(10000); }
    puts("READY 4");
    do { usleep(10000); bootid(after); } while (!memcmp(before, after, sizeof before));
    // Allow calls spanning the host's snapshot interval to finish.
    usleep(100000);
    for (int i = 0; i < N; i++) initial[i] = s->pair[i].calls;
    for (long end = ms() + 2000; ms() < end;) { check(); usleep(10000); }
    for (int i = 0; i < N; i++) {
        if (initial[i] == s->pair[i].calls) abort();
        initial[i] = s->pair[i].calls;
    }
    s->phase = 1; // keep changing the affinities of the now sleeping tasks
    int fd = open("/proc/kwpark", O_WRONLY);
    unsigned last = done();
    for (int i = 0; i < CYCLES; i++) {
        if (write(fd, "1", 1) != 1) abort();
        unsigned n;
        while ((n = done()) == last) { check(); sched_yield(); }
        last = n;
        check();
    }
    close(fd);
    s->phase = 2;
    for (int i = 0; i < N; i++) {
        int status;
        // A final uninterruptible waiter cannot be hidden by killing its target.
        if (waitpid(waker[i], &status, 0) != waker[i] || status ||
            s->pair[i].calls == initial[i]) abort();
        count += s->pair[i].calls;
    }
    check();
    for (int i = 0; i < N; i++) {
        kill(sleeper[i], SIGKILL);
        waitpid(sleeper[i], NULL, 0);
    }
    printf("PASS %d cycles %u affinity calls\n", CYCLES, count);
    for (;;) pause();
}
`;

function initrd(){
  const dir=mkdtempSync(join(tmpdir(),'tp30-smp-'));
  try{
    const src=join(dir,'init.c'),exe=join(dir,'init');
    writeFileSync(src,guest);
    execFileSync(process.env.CC??'gcc',['-O2','-static',src,'-o',exe],{stdio:'inherit'});
    const pad=b=>Buffer.concat([b,Buffer.alloc(-b.length&3)]);
    function entry(name,mode,data=Buffer.alloc(0),major=0,minor=0){
      const h=[1,mode,0,0,1,0,data.length,0,0,major,minor,name.length+1,0];
      return Buffer.concat([pad(Buffer.from('070701'+h.map(v=>v.toString(16).padStart(8,'0')).join('')+name+'\0')),pad(data)]);
    }
    return Buffer.concat([entry('dev',0o40755),entry('dev/console',0o20600,undefined,5,1),
      entry('init',0o100755,readFileSync(exe)),entry('TRAILER!!!',0)]);
  }finally{rmSync(dir,{recursive:true});}
}

test('four CPUs restore during affinity changes and complete 500 consecutive park cycles',
  {skip:!process.argv[3],timeout:180000},async()=>{
    const sdk=['vendor/js','js'].map(d=>new URL(d+'/node.ts',import.meta.url)).find(u=>existsSync(u));
    const {createKernel}=await import(sdk);
    const kernel=new WebAssembly.Module(readFileSync(process.argv[2]));
    async function run(restore){
      const decoder=new TextDecoder();
      let out='',timer,vm;
      const ready=Promise.withResolvers();
      try{
        vm=await createKernel({kernel,cpus:4,memoryMiB:512,
          ...restore?{restore}:{initrd:initrd(),cmdline:'console=hvc0 rdinit=/init loglevel=4'},
          onOutput(chunk){
            out+=decoder.decode(chunk,{stream:true}).replaceAll('\r','');
            if(/FAIL |Kernel panic|BUG:|WARNING:/.test(out))ready.reject(Error(out));
            const m=out.match(restore?/PASS 500 cycles (\d+) affinity calls\n/:/READY 4\n/);
            if(m)ready.resolve(m);
          },
        });
        timer=setTimeout(()=>ready.reject(Error('No progress in SMP guest\n'+out)),restore?120000:30000);
        const match=await ready.promise;
        if(restore){
          assert(Number(match[1])>40,out);
          console.log('  '+match[0].trim());
        }else{
          const snapshot=await vm.snapshot({stop:true});
          vm=null;
          return snapshot;
        }
      }finally{clearTimeout(timer);await vm?.stop();}
    }
    await run(await run());
  });
