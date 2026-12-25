// SPDX-License-Identifier: AGPL-3.0-only
// Portable cross-PC host resource scaling for Tabphone v4.
// Adapts vCPU count, I/O worker pool width, guest RAM fallback ladder, and
// OPFS cache budget to the visitor's actual desktop hardware (4-core laptops
// through 16+ core workstations, x86_64 or ARM64, Windows/Linux/macOS).

const fullCpus = 16, fullRamMiB = 3840;

export function fullVmRequired(env) {
  return env?.LAB_ENFORCE_FULL_VM === '1' || env?.LAB_ADAPTIVE_HOST === '0';
}

export function checkGuestVm({cpus, ramMiB, requestedCpus, requestedRamMiB} = {}, enforceFullVm = false) {
  if (enforceFullVm)
    console.info(`[Host] requested ${requestedCpus ?? fullCpus} vCPUs / ${requestedRamMiB ?? fullRamMiB} MiB, actual ${cpus} vCPUs / ${ramMiB} MiB`);
  if (!Number.isInteger(cpus) || !Number.isInteger(ramMiB) || cpus < 1 || ramMiB < 1)
    throw Error(`Missing actual VM stats (cpus=${cpus}, ramMiB=${ramMiB})`);
  if (enforceFullVm && (cpus !== fullCpus || ramMiB !== fullRamMiB))
    throw Error(`Full VM requires exactly ${fullCpus} vCPUs / ${fullRamMiB} MiB, got ${cpus} vCPUs / ${ramMiB} MiB`);
}

export function selectHostProfile(env = globalThis, opts = {}) {
  const configuredCpus = Number(opts.configuredCpus || fullCpus);
  const configuredMemoryMiB = Number(opts.configuredMemoryMiB || fullRamMiB);
  const adaptive = !(opts.adaptive === false || opts.enforceFullVm || fullVmRequired(env));

  const rawCores = Number(env?.navigator?.hardwareConcurrency);
  const hostCores = Number.isFinite(rawCores) && rawCores >= 1 ? Math.floor(rawCores) : 8;
  const rawMem = Number(env?.navigator?.deviceMemory);
  const deviceMemoryGiB = Number.isFinite(rawMem) && rawMem > 0 ? rawMem : 8;

  // Leave host cores for WebGPU driver, Chromium compositor, and I/O workers
  // so lower-core x86_64/ARM64 PCs do not thrash workers against guest vCPUs.
  let cpus;
  if (hostCores <= 6) cpus = 4;
  else if (hostCores <= 8) cpus = 6;
  else if (hostCores <= 12) cpus = 8;
  else if (hostCores <= 14) cpus = 12;
  else cpus = Math.min(configuredCpus, 16);
  cpus = Math.max(4, Math.min(configuredCpus, cpus));
  if (!adaptive) cpus = fullCpus;

  // Scale FileReaderSync worker count to host cores: 2 on <=6-core laptops to
  // avoid oversubscription, 4 on 8+-core desktops to drain parallel boot bursts.
  const ioWorkers = Number(opts.ioWorkers || (hostCores <= 6 ? 2 : 4));

  // Scale sharded async JIT compiler workers (power of 2 for bitmask sharding):
  // 1 on <=4-core laptops, 2 on 5..10-core systems, and 4 on 12+-core desktops
  // (measured optimal in Tabphone v23 with synchronous off-thread Liftoff
  // prewarming + 24-member first-tier folded regions).
  const rawJit = Number(opts.jitWorkers || (hostCores <= 4 ? 1 : hostCores <= 10 ? 2 : 4));
  const jitWorkers = rawJit >= 4 ? 4 : rawJit >= 2 ? 2 : 1;

  // Respect deviceMemory hints (Chromium caps at 8 GiB) and supply a safe
  // fallback ladder so lower-RAM hosts still boot cleanly.
  const memoryMiB = !adaptive ? fullRamMiB :
    deviceMemoryGiB <= 4 ? Math.min(configuredMemoryMiB, 2560) : configuredMemoryMiB;
  const memoryFallbackMiB = adaptive ? [3072, 2560, 2048].filter(m => m < memoryMiB) : [];

  return {
    adaptive,
    requestedCpus: configuredCpus,
    requestedRamMiB: configuredMemoryMiB,
    hostCores,
    deviceMemoryGiB,
    cpus,
    ioWorkers,
    jitWorkers,
    memoryMiB,
    memoryFallbackMiB,
    opfsQuotaFactor: deviceMemoryGiB <= 4 ? 0.5 : 1,
  };
}

export async function selectOpfsBudgetMiB(env = globalThis, numWorkers = 2, factor = 1) {
  try {
    if (!env?.navigator?.storage?.getDirectory) return 0;
    const est = await env.navigator.storage.estimate?.();
    if (est && Number.isFinite(est.quota) && Number.isFinite(est.usage)) {
      const availMiB = (est.quota - est.usage) / (1024 * 1024);
      if (availMiB < 1024) return 0;
      if (availMiB < 2048) return Math.max(32, Math.floor((128 / Math.max(1, numWorkers)) * factor));
      if (availMiB < 4096) return Math.max(64, Math.floor((384 / Math.max(1, numWorkers)) * factor));
    }
    // 768 MiB total across all I/O workers fits the full iOS boot working set
    // (dyld_shared_cache + SpringBoard + backboardd) without thrashing evictions.
    return Math.max(64, Math.floor((768 / Math.max(1, numWorkers)) * factor));
  } catch {
    return 0;
  }
}
