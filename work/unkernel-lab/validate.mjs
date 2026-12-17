// SPDX-License-Identifier: GPL-3.0-or-later
export function check(label, out, status, gpu = []) {
  if (status !== 0) throw Error(label + ' failed, exit ' + status);
  const require = s => {
    if (!out.includes(s)) throw Error(label + ' missing ' + s);
  };
  if (label === 'p0probe') {
    for (const s of ['reserve 8..64 GiB: ok','reserve shared cache base 0x180000000: ok',
      'memfd across fork + shared futex: ok','guest svc trapped=1','ret=42; host getpid still works: 1']) require(s);
  } else if (label === 'df') {
    require('/dev/disk0s1s1');
    require('/private/var');
    require('/System/Cryptexes/OS');
  } else if (label === 'vm_stat') {
    require('Mach Virtual Memory Statistics: (page size of 16384 bytes)');
    require('Pages active:');
    require('Swapouts:');
  } else if (label === 'foundation') {
    for(const s of ['1 foundation: NSString 27, array count 3','2 pthread joined: 42',
      '3 dispatch_async: 7','4 dispatch_after on main: fired','5 NSTimer ticks: 3',
      '7 serial queue: sum 5050 inner 5050','done']) require(s);
  } else if (label === 'metal') {
    for (const s of ['blit','compute','signal before wait','wake blur','shared event handle',
      'framebuffer fetch','outline coordinates','alpha thresholds','IOSurface and shared events',
      'QuartzCore glass']) require('Metal: '+s+' verified');
    const words = Array.from(out.matchAll(/Metal: IOSurface ([0-9a-f]{8})/g), m=>m[1]);
    if (words.length !== 18 || new Set(words).size !== 18) throw Error('Incorrect IOSurface count');
    if (gpu.filter(s=>/^WebGPU completed \d+ Metal ops/.test(s)).length !== 28 ||
        gpu.some(s=>/rejected|failed/i.test(s))) throw Error('Metal queue did not pass');
    const glass = new Set(gpu.filter(s=>s.startsWith('QuartzCore glass executed: ')).map(s=>s.split(': ')[1]));
    for (const suffix of ['lpf','lph']) {
      for (const name of ['background_r','background_minimal','background_cr','background_c',
        'background_e','background_re','background_ce','background_all','foreground']) {
        const shader = 'glass_'+name+'_'+suffix;
        if (!glass.has(shader)) throw Error('Did not execute '+shader);
      }
    }
    return {readbacks:words, glass:[...glass], commands:28};
  }
}
