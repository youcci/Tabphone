## Where launch time goes

Two more diagnostic runs sampled each virtual CPU up to 100 times a second. The browser counted samples in roughly 50 ms intervals. For each of four warm launches, it found the longest gap between input and the first matching Stopwatch frame, including the intervals between updates. The median of those gaps was 1.93 s with a 65,536-instruction JIT threshold. During those gaps SpringBoard occupied about 1.8 of the 3.55 active virtual CPUs, while backboardd used 0.2. The JIT spent a median of 86 ms compiling across workers during those same pauses. Time spent executing guest code is separate from compilation time.

- The [65,536-instruction run](Tabphone-cpu-65536.json) used the experimental toolbar swipe timing. It reached Home with wallpaper in 151.18 s. The first Clock launch took 11.59 s. After Settings reopened, the final swipe produced 35 subsequent canvas updates but stayed in Settings. That action timed out and is excluded from the CPU summaries. This is a partial run.
- The [32,768-instruction run](Tabphone-cpu-32768.json) restored the normal input timing. It reached the grid at 169.84 s without a confirmed wallpaper and opened Clock in 14.29 s. Reopens took a median of 2.62 s and returns took 2.18 s. All interactions completed. The fraction of pre-input user samples in compiled code rose from 45.1% to 50.8%, with a median of 964 compilations during the longest warm-launch pauses, up from 322. The smaller threshold is left off.

Both runs used Metal batching. CPU sampling adds overhead. The runs also differ in load and input pacing. These observations cannot establish the cause of the missed swipe or isolate a change in real-world speed.

