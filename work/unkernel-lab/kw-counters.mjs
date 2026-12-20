// SPDX-License-Identifier: AGPL-3.0-only
// Compact aggregate of the pinned SDK's KwemuStats. No register values,
// code words, addresses, process names or individual CPU records.
const opNames=(`nop movi movk mov add_i adds_i logic_i ands_i addsub_r addsubs_r add_rr adds_rr logic_r ands_r logic_ror
  ubfm sbfm bfm extr lslv lsrv asrv rorv csel ccmp madd maddl umulh smulh udiv sdiv rev1 adc
  ldr8_i ldr16_i ldr32_i ldr64_i ldr8_w ldr16_w ldr32_w ldr64_w ldr8_r ldr16_r ldr32_r ldr64_r
  str8_i str16_i str32_i str64_i str8_w str16_w str32_w str64_w str8_r str16_r str32_r str64_r
  ldp32 ldp64 ldp32_w ldp64_w stp32 stp64 stp32_w stp64_w ldr_v ldr_q_i ldr_q_w ldr_q_r
  str_q_i str_q_w str_q_r ldp_q ldp_q_w stp_q stp_q_w
  bcond_x cbz_x tbz_x b_f bl_f bcond cbz tbz b bl br blr goto generic`).split(/\s+/);

export const pairClasses='nop movi movk mov add_i adds_i logic_i add_r adds_r logic_r bits cond ldr64_i ldrSmall ldrOther str ldp stp vecMem bcond cbz tbz direct indirect generic goto math'.split(' ');
export function cpuCounters(stats,trackPairs=false){
  const ready=stats?.kwemuCpus?.filter(Boolean)??[];
  if(!ready.length)return;
  // Stats, op_hist, JitStats.insns, handbacks, hb, hb_gen, jx.
  // Ignore the per-instruction gen_words tail.
  const sums=new Float64Array(11+192+2+192+40+64);
  const pairs=trackPairs?new Array(27*28).fill(0):undefined;
  let retired=0;
  for(const {icount,words} of ready){
    if(words.length!==sums.length+3*256)throw Error('Unexpected kwemu counter layout');
    if(pairs){
      // Only a tagged diagnostic build can use this space. On regular
      // kernels the tail may contain bits of guest instructions.
      if(words.at(-1)!==2701&&!words.slice(sums.length).every(n=>n===0)){
        throw Error('Missing kwemu pair counter marker');
      }
      for(let i=0;i<pairs.length;i++)pairs[i]+=words[sums.length+i];
    }
    retired+=icount;
    for(let i=0;i<sums.length;i++)sums[i]+=words[i];
  }
  const group=(start,names)=>Object.fromEntries(names.split(' ').map((name,i)=>[name,sums[start+i]]));
  const nonzero=start=>Object.fromEntries(opNames.flatMap((name,i)=>sums[start+i]?[[name,sums[start+i]]]:[]));
  return {
    cpus:ready.length,retired,pairs,
    ...group(0,'slow revalidated decoded resets blocks blockInsns steps walkR walkW walkX generic'),
    ...group(203,'compiledInsns handbacks'),
    decode:group(11+150,'nurseryResets liveBlocks liveSlots tenBlocks tenSlots tenResets gone changed host evict empty slots keptHeat compiledBlocks tenEvicted tenEvictedCompiled'),
    victims:group(205+100+6,'byCompiled lost bothCompiled halved halvedLost retireAll icInvalidate cross15 cross16'),
    // Reserved hb slots after Gx.mark_drops, populated by the separate bstats kernel.
    broadcast:group(205+137,'checks overflow missing tags marked unknown'),
    cohereFiltered:sums[205+143],
    countdown:Array.from(sums.slice(205+115,205+135)),
    interpreted:group(397,'never countdown staticTail dynamicTail staticReturns dynamicReturns dropLoss resetLoss drops resetDrops'),
    regions:group(397+10,'compiles skips fails shortened evictions frees grows members'),
    freed:group(437+59,'grow exitGrow clock ring other'),
    chain:group(205+160,'chained chainLeft v2Xfer'),
    exits:{entries:sums[437],handbacks:sums[438],side:sums[439],direct:sums[440],jalr:sums[441],
      regionHops:sums[437+15],regionStale:sums[437+16],regionStop:sums[437+17],regionOut:sums[437+18],
      sameRegion:sums[437+19],selfLoop:sums[437+20],otherRegion:sums[437+21],otherFull:sums[437+22],
      stop:sums[437+24],sideRegion:sums[437+25]},
    ops:nonzero(11),handedBack:nonzero(205),
    fp:group(11+166,'addD addS subD subS mulD mulS divD divS sqrt absNeg movReg convert round minMax nmul signed unsigned toSigned toUnsigned otherConversions select movImm madd compare memory other'),
    hbClass:group(397+19,'fp simdMove simdMath simdMem crypto ordered otherMemory system register other'),
    genericClasses:group(397+29,'fp simdMove simdMath simdMem crypto ordered otherMemory system register other')
  };
}
