// SPDX-License-Identifier: AGPL-3.0-only
// In-browser equivalent of the pinned kwemu build option
// -Dkwemu-jit-threshold. Only the v10 bundle is supported. Preserve the
// stock feedback loop that doubles this budget if the engine compiles slowly.
import {smpKernelFromBundle} from './vendor/js/core/kpatch.ts';

export const stockBudget=1<<17;
const builds=[
  {sha:'0433c03a3d55a6357aaedfffe247c34807026c90a97af46254509e02863c02cc',
    init:[0xfe11,0x1dc67],cost:[0x7a91a7,0x7a91c2]},
  {sha:'350a26026df03026bfb08f0386de0463c1c86885f3cda1ebfdc71edc916359be',
    init:[0x7c890d,0x7fb242],cost:[0x7fd82c,0x7fd847]}
];

async function verify(bytes,build){
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const hex=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
  if(hex!==build.sha)throw Error('Unexpected unkernel build for ARM64 tuning');
}

export async function tuneKernel(bundle,smp,budget){
  if(budget===stockBudget)return bundle;
  if(![32768,65536,262144].includes(budget))throw Error('Unsupported JIT instruction budget');
  await verify(bundle,builds[0]);
  // Derive SMP *before* tuning. The SDK delta is relative to the stock UP
  // kernel. An already expanded SMP bundle has no delta for the SDK to apply.
  const bytes=smp?await smpKernelFromBundle(bundle):new Uint8Array(bundle);
  if(!bytes)throw Error('Missing SMP kernel');
  const build=builds[Number(smp)];
  if(smp)await verify(bytes,build);
  // jitcore.zig askHost (init and resume/reset), then costShift (shift
  // operand and overflow check). All four values are three-byte signed
  // LEB128 immediates. No code moves, other constants and data stay intact.
  for(const p of [...build.init,...build.cost]){
    if(bytes[p]!==0x41||bytes[p+1]!==0x80||bytes[p+2]!==0x80||bytes[p+3]!==8)
      throw Error('JIT threshold encoding changed');
    bytes[p+3]=budget>>14;
  }
  return bytes;
}
