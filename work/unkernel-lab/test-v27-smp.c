// SPDX-License-Identifier: GPL-2.0-only
// PID 1 of the kernels that test-v27-smp.mjs boots. Its "R" lines are the same
// on any aarch64 Linux: run it as an ordinary process to see them.
//   gcc -O2 -static -pthread test-v27-smp.c -o init
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

typedef uint64_t u64;
#define PAGE __attribute__((noinline, aligned(4096)))
#define WORKERS 6

static int guest;
static void pin(int cpu)
{
	cpu_set_t s;
	CPU_ZERO(&s);
	CPU_SET(cpu, &s);
	if (guest) sched_setaffinity(0, sizeof s, &s);
}

static __attribute__((noinline)) u64 leaf(u64 x) { return (x ^ x >> 29) * 0xbf58476d1ce4e5b9ull; }
PAGE static u64 far1(u64 x) { return leaf(x + 1) ^ x << 7; }
PAGE static u64 far2(u64 x) { return x & 8 ? far1(x) : x * 31 + 7; }

/* A page of cases of which more and more run, so that its region grows. */
#define GROW(name) PAGE static u64 name(u64 x, unsigned cases) \
{ \
	switch ((x >> 5) % cases) { \
	case 0: x += 0x9e3779b97f4a7c15ull; break; \
	case 1: x ^= x >> 13; x *= 5; break; \
	case 2: x = far1(x); break; \
	case 3: x = (x << 9 | x >> 55) + 3; break; \
	case 4: for (int i = 0; i < 6; i++) x += x >> 3 ^ i; break; \
	case 5: x = x * 25 ^ 0x5555; break; \
	case 6: x = far2(x); break; \
	case 7: x -= x >> 11; x ^= 77; break; \
	case 8: x = leaf(x); break; \
	case 9: x ^= x << 21; x ^= x >> 35; x ^= x << 4; break; \
	case 10: x = ~x + (x >> 7); break; \
	case 11: x = x / ((x & 15) + 3) + (x << 40); break; \
	case 12: x = far2(far1(x)); break; \
	case 13: x += __builtin_popcountll(x); x *= 9; break; \
	case 14: x = __builtin_bswap64(x) + 11; break; \
	case 15: x ^= (x & 1) ? 0x1234567 : x >> 17; break; \
	case 16: x = (x | 1) * (x >> 32 | 1); break; \
	case 17: x = leaf(leaf(x) + 5); break; \
	default: x = x * 33 + cases; break; \
	} \
	return leaf(x) + cases; \
}
GROW(grow0) GROW(grow1) GROW(grow2)

static void *worker(void *p)
{
	u64 (*const fn[3])(u64, unsigned) = { grow0, grow1, grow2 };
	u64 *sum = p, id = *sum, x = id * 1000003 + 1;
	if (id < 4) pin(id); /* the others move about */
	for (int r = 0; r < 24; r++) {
		for (int i = 0; i < 60000; i++)
			x = fn[(i >> 9) % 3](x, 2 + r * 19 / 24);
		if (r % 6 == 5) usleep(3000);
	}
	*sum = x;
	return 0;
}

/* Code that one thread replaces all the time and two run: 8 copies, in turn. */
static uint32_t *code;
static _Atomic u64 published;
static _Atomic int smc_done;
static u64 (*copy(u64 k))(u64) { return (u64 (*)(u64))(void *)(code + k % 8 * 64); }
static void emit(u64 k)
{
	uint32_t *c = code + k % 8 * 64;
	int n = 0;
	while (n < (int)(k % 40)) c[n++] = 0xd503201f; /* nop */
	c[n++] = 0x91000000 | (uint32_t)(k & 4095) << 10; /* add x0, x0, #k */
	c[n++] = 0xd65f03c0; /* ret */
	__builtin___clear_cache((char *)c, (char *)(c + n));
}
static void *smc_writer(void *p)
{
	u64 sum = 0;
	for (u64 k = 8; k < 1500; k++) {
		emit(k);
		for (int i = 0; i < (k % 97 ? 300 : 20000); i++) sum += copy(k)(i);
		atomic_store_explicit(&published, k, memory_order_release);
	}
	atomic_store(&smc_done, 1);
	*(u64 *)p = sum;
	return 0;
}
/* A version published before an ISB runs, unless it was replaced meanwhile. */
static void *smc_reader(void *p)
{
	u64 bad = 0;
	while (!atomic_load(&smc_done)) {
		u64 k = atomic_load_explicit(&published, memory_order_acquire);
		if (k < 16) continue;
		k -= 4;
		__asm__ volatile("isb");
		u64 r = copy(k)(0);
		__asm__ volatile("isb");
		if (atomic_load_explicit(&published, memory_order_acquire) < k + 6 && r != k) bad++;
	}
	*(u64 *)p = bad;
	return 0;
}

static int pipes[2][2];
static void *pong(void *p)
{
	unsigned char c;
	while (read(pipes[0][0], &c, 1) == 1) {
		c = c * 5 + 1;
		if (write(pipes[1][1], &c, 1) != 1) break;
	}
	return p;
}
static u64 pingpong(void)
{
	pthread_t t;
	unsigned char c = 3;
	u64 h = 14695981039346656037ull;
	if (pipe(pipes[0]) || pipe(pipes[1])) return 0;
	pthread_create(&t, 0, pong, 0);
	for (int i = 0; i < 1500; i++) {
		if (write(pipes[0][1], &c, 1) != 1 || read(pipes[1][0], &c, 1) != 1) return 0;
		h = (h ^ c) * 1099511628211ull;
	}
	close(pipes[0][1]);
	pthread_join(t, 0);
	return h;
}

static void param(const char *name, const char *set)
{
	char path[128], buf[32] = "";
	snprintf(path, sizeof path, "/sys/module/kernel/parameters/%s", name);
	int fd = open(path, O_RDWR);
	if (set && write(fd, set, strlen(set)) < 0) printf("P %s: errno %d\n", name, errno);
	if (fd < 0 || pread(fd, buf, sizeof buf - 1, 0) <= 0) strcpy(buf, "missing\n");
	printf("P %s %s", name, buf);
	close(fd);
}

/* Tasks that never leave user mode by themselves, and one in a system call. */
static _Atomic int spin_stop;
static void *spinner(void *p)
{
	u64 x = 1;
	pin((intptr_t)p);
	while (!atomic_load_explicit(&spin_stop, memory_order_relaxed)) x = grow0(x, 18);
	return (void *)x;
}
static void *sleeper(void *p)
{
	struct epoll_event e;
	struct timespec a, b;
	clock_gettime(CLOCK_MONOTONIC, &a);
	int r = epoll_wait(epoll_create1(0), &e, 1, 1200);
	int err = errno;
	clock_gettime(CLOCK_MONOTONIC, &b);
	if (r < 0) printf("E sleeper: errno %d\n", err);
	else printf("E sleeper %s\n", (b.tv_sec - a.tv_sec) * 1000 + (b.tv_nsec - a.tv_nsec) / 1000000 >= 1190 ? "slept" : "woke early");
	return p;
}
static void reenter(void)
{
	pthread_t t[4];
	pin(0);
	pthread_create(&t[0], 0, sleeper, 0);
	for (intptr_t i = 1; i < 4; i++) pthread_create(&t[i], 0, spinner, (void *)i);
	usleep(300000);
	printf("RING\n"); /* the host rings now */
	usleep(300000);
	printf("RANG\n");
	param("kw_reenter", "77\n");
	usleep(300000);
	printf("SET\n");
	usleep(100000);
	atomic_store(&spin_stop, 1);
	for (int i = 0; i < 4; i++) pthread_join(t[i], 0);
}

int main(void)
{
	pthread_t w[WORKERS], a, b;
	u64 sum[WORKERS], smc = 0, bad = 0;
	setvbuf(stdout, 0, _IOLBF, 0);
	guest = getpid() == 1;
	if (guest) {
		mkdir("/sys", 0755);
		mount("sysfs", "/sys", "sysfs", 0, 0);
		/* the other CPUs come up in CPU 0's first idle */
		for (int i = 0; i < 500 && sysconf(_SC_NPROCESSORS_ONLN) < 4; i++) usleep(10000);
		printf("CPUs %ld\n", sysconf(_SC_NPROCESSORS_ONLN));
		param("kw_shared_fast", 0);
		param("kw_admit", 0);
	}
	code = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	for (u64 k = 0; k < 8; k++) emit(k);
	pthread_create(&a, 0, smc_writer, &smc);
	pthread_create(&b, 0, smc_reader, &bad);
	for (int i = 0; i < WORKERS; i++) { sum[i] = i; pthread_create(&w[i], 0, worker, &sum[i]); }
	u64 h = pingpong();
	for (int i = 0; i < WORKERS; i++) { pthread_join(w[i], 0); printf("R worker %016llx\n", (unsigned long long)sum[i]); }
	pthread_join(a, 0);
	pthread_join(b, 0);
	printf("R smc %016llx %llu\nR pipe %016llx\n", (unsigned long long)smc, (unsigned long long)bad, (unsigned long long)h);
	if (!guest) return 0;
	param("kw_shared_fast", "32768\n");
	param("kw_admit", "0\n");
	reenter();
	printf("DONE\n");
	usleep(200000);
	reboot(RB_POWER_OFF);
	return 1;
}
