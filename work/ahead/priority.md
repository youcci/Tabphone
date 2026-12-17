### Where to focus next

1. Measure the path from the display socket to SpringBoard's first confirmed window update. Record guest event delivery, the first matching layer property change and the first matching window geometry separately. A gesture on its own cannot establish which transition the guest accepted.
2. Profile instruction dispatch and memory access across the hottest SpringBoard regions. The sampled Objective-C dispatcher accounts for only about one tenth of the service's translated instructions. Even eliminating the entire routine would leave most of this work. Look for savings across many calls, including the cost of returning to the dispatcher and reconstructing register state.
3. After the first layer update, identify adjacent backboardd tile operations whose intermediate results stay private. A single WebGPU submission can then replace several synchronous jobs if the bridge can preserve guest access order. Test aliasing, writes from other cores, faults and early CPU reads before allowing the guest to proceed. Keep short synchronous rows local unless the full round trip is faster.

