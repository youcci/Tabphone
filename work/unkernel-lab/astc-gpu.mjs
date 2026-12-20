// SPDX-License-Identifier: AGPL-3.0-only
// Portable WebGPU compute shader ASTC 4x4 and 8x8 LDR decoder for GPUs
// without hardware texture-compression-astc (NVIDIA/AMD/Intel desktop PCs).
// Follows the Khronos ASTC LDR specification (BISE trit/quint/bit unpacking,
// void-extent, partitions, dual-plane weights, bilinear weight infill, and
// all LDR endpoint modes 0,1,4,5,6,8,9,10,12,13).

const astcDecodeWGSL = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  blockSize: u32,
  blocksX: u32,
  blocksY: u32,
  pitchWords: u32,
  outStrideWords: u32,
  _pad: u32,
};

@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@group(0) @binding(2) var<uniform> p: Params;

// BISE encoding types: 0 = JustBits, 1 = Trit, 2 = Quint.
const ENC_TYPE = array<u32, 22>(
  0u, 0u, 1u, 0u, 2u, 1u, 0u, 2u, 1u, 0u, 2u, 1u, 0u, 2u, 1u, 0u, 2u, 1u, 0u, 2u, 1u, 0u
);
const ENC_BITS = array<u32, 22>(
  0u, 1u, 0u, 2u, 0u, 1u, 3u, 1u, 2u, 4u, 2u, 3u, 5u, 3u, 4u, 6u, 4u, 5u, 7u, 5u, 6u, 8u
);

fn biseBitLength(encType: u32, numBits: u32, nVals: u32) -> u32 {
  var total = numBits * nVals;
  if (encType == 1u) {
    total += (nVals * 8u + 4u) / 5u;
  } else if (encType == 2u) {
    total += (nVals * 7u + 2u) / 3u;
  }
  return total;
}

fn weightEncIndex(maxWeight: u32) -> u32 {
  switch (maxWeight) {
    case 1u:  { return 1u; }
    case 2u:  { return 2u; }
    case 3u:  { return 3u; }
    case 4u:  { return 4u; }
    case 5u:  { return 5u; }
    case 7u:  { return 6u; }
    case 9u:  { return 7u; }
    case 11u: { return 8u; }
    case 15u: { return 9u; }
    case 19u: { return 10u; }
    case 23u: { return 11u; }
    case 31u: { return 12u; }
    default:  { return 0u; }
  }
}

fn getBits(v: vec4<u32>, pos: u32, count: u32) -> u32 {
  if (count == 0u || pos >= 128u) { return 0u; }
  let wi = pos >> 5u;
  let bo = pos & 31u;
  var val = v[wi] >> bo;
  if (bo != 0u && bo + count > 32u && wi < 3u) {
    val |= v[wi + 1u] << (32u - bo);
  }
  if (count == 32u) { return val; }
  return val & ((1u << count) - 1u);
}

fn mask128(v: vec4<u32>, keepBits: u32) -> vec4<u32> {
  var out = vec4<u32>(0u);
  for (var i = 0u; i < 4u; i++) {
    let base = i * 32u;
    if (keepBits >= base + 32u) {
      out[i] = v[i];
    } else if (keepBits > base) {
      let rem = keepBits - base;
      out[i] = v[i] & ((1u << rem) - 1u);
    }
  }
  return out;
}

fn extract128(v: vec4<u32>, start: u32, len: u32) -> vec4<u32> {
  var out = vec4<u32>(
    getBits(v, start, 32u),
    getBits(v, start + 32u, 32u),
    getBits(v, start + 64u, 32u),
    getBits(v, start + 96u, 32u)
  );
  return mask128(out, len);
}

fn replicateBits(val: u32, numBits: u32, toBit: u32) -> u32 {
  if (numBits == 0u || toBit == 0u) { return 0u; }
  var res = val << (toBit - numBits);
  var shift = numBits;
  for (var iter = 0u; iter < 4u; iter++) {
    if (shift >= toBit) { break; }
    let next = res >> shift;
    if (next == 0u) { break; }
    res |= next;
    shift *= 2u;
  }
  return res;
}

fn unquantColor(a: u32, b: u32, c: u32, d: u32) -> u32 {
  let t = (d * c + b) ^ a;
  return ((a & 0x80u) | (t >> 2u)) & 0xffu;
}

fn unquantWeight(a: u32, b: u32, c: u32, d: u32) -> u32 {
  let t = (d * c + b) ^ a;
  return (a & 0x20u) | (t >> 2u);
}

fn decodeTritColor(trit: u32, bitval: u32, bitlen: u32) -> u32 {
  let a = (bitval & 1u) * 0x1ffu;
  let x = bitval >> 1u;
  var b = 0u;
  var c = 0u;
  switch (bitlen) {
    case 1u: { c = 204u; b = 0u; }
    case 2u: { c = 93u;  b = (x << 8u) | (x << 4u) | (x << 2u) | (x << 1u); }
    case 3u: { c = 44u;  b = (x << 7u) | (x << 2u) | x; }
    case 4u: { c = 22u;  b = (x << 6u) | x; }
    case 5u: { c = 11u;  b = (x << 5u) | (x >> 2u); }
    case 6u: { c = 5u;   b = (x << 4u) | (x >> 4u); }
    default: { return 0u; }
  }
  return unquantColor(a, b, c, trit);
}

fn decodeQuintColor(quint: u32, bitval: u32, bitlen: u32) -> u32 {
  let a = (bitval & 1u) * 0x1ffu;
  let x = bitval >> 1u;
  var b = 0u;
  var c = 0u;
  switch (bitlen) {
    case 1u: { c = 113u; b = 0u; }
    case 2u: { c = 54u;  b = (x << 8u) | (x << 3u) | (x << 2u); }
    case 3u: { c = 26u;  b = (x << 7u) | (x << 1u) | (x >> 1u); }
    case 4u: { c = 13u;  b = (x << 6u) | (x >> 1u); }
    case 5u: { c = 6u;   b = (x << 5u) | (x >> 3u); }
    default: { return 0u; }
  }
  return unquantColor(a, b, c, quint);
}

fn decodeTritWeight(trit: u32, bitval: u32, bitlen: u32) -> u32 {
  if (bitlen == 0u) {
    if (trit == 0u) { return 0u; }
    if (trit == 1u) { return 32u; }
    return 63u;
  }
  let a = (bitval & 1u) * 0x7fu;
  let x = bitval >> 1u;
  var b = 0u;
  var c = 0u;
  switch (bitlen) {
    case 1u: { c = 50u; b = 0u; }
    case 2u: { c = 23u; b = (x << 6u) | (x << 2u) | x; }
    case 3u: { c = 11u; b = (x << 5u) | x; }
    default: { return 0u; }
  }
  return unquantWeight(a, b, c, trit);
}

fn decodeQuintWeight(quint: u32, bitval: u32, bitlen: u32) -> u32 {
  if (bitlen == 0u) {
    switch (quint) {
      case 0u: { return 0u; }
      case 1u: { return 16u; }
      case 2u: { return 32u; }
      case 3u: { return 47u; }
      default: { return 63u; }
    }
  }
  let a = (bitval & 1u) * 0x7fu;
  var b = 0u;
  var c = 0u;
  switch (bitlen) {
    case 1u: { c = 28u; b = 0u; }
    case 2u: { c = 13u; let x = bitval >> 1u; b = (x << 6u) | (x << 1u); }
    default: { return 0u; }
  }
  return unquantWeight(a, b, c, quint);
}

struct TritGroup {
  m0: u32, m1: u32, m2: u32, m3: u32, m4: u32,
  t0: u32, t1: u32, t2: u32, t3: u32, t4: u32,
  nextPos: u32,
};

fn readTritGroup(bits: vec4<u32>, startPos: u32, bpv: u32) -> TritGroup {
  var pos = startPos;
  let m0 = getBits(bits, pos, bpv); pos += bpv;
  var tt = getBits(bits, pos, 2u);  pos += 2u;
  let m1 = getBits(bits, pos, bpv); pos += bpv;
  tt |= getBits(bits, pos, 2u) << 2u; pos += 2u;
  let m2 = getBits(bits, pos, bpv); pos += bpv;
  tt |= getBits(bits, pos, 1u) << 4u; pos += 1u;
  let m3 = getBits(bits, pos, bpv); pos += bpv;
  tt |= getBits(bits, pos, 2u) << 5u; pos += 2u;
  let m4 = getBits(bits, pos, bpv); pos += bpv;
  tt |= getBits(bits, pos, 1u) << 7u; pos += 1u;

  var c = 0u;
  var t3 = 0u;
  var t4 = 0u;
  if (((tt >> 2u) & 7u) == 7u) {
    c = (((tt >> 5u) & 7u) << 2u) | (tt & 3u);
    t3 = 2u;
    t4 = 2u;
  } else {
    c = tt & 31u;
    if (((tt >> 5u) & 3u) == 3u) {
      t4 = 2u;
      t3 = (tt >> 7u) & 1u;
    } else {
      t4 = (tt >> 7u) & 1u;
      t3 = (tt >> 5u) & 3u;
    }
  }

  var t0 = 0u;
  var t1 = 0u;
  var t2 = 0u;
  if ((c & 3u) == 3u) {
    t2 = 2u;
    t1 = (c >> 4u) & 1u;
    let c3 = (c >> 3u) & 1u;
    let c2 = (c >> 2u) & 1u;
    t0 = (c3 << 1u) | (c2 & (1u - c3));
  } else if (((c >> 2u) & 3u) == 3u) {
    t2 = 2u;
    t1 = 2u;
    t0 = c & 3u;
  } else {
    t2 = (c >> 4u) & 1u;
    t1 = (c >> 2u) & 3u;
    let c1 = (c >> 1u) & 1u;
    let c0 = c & 1u;
    t0 = (c1 << 1u) | (c0 & (1u - c1));
  }
  return TritGroup(m0, m1, m2, m3, m4, t0, t1, t2, t3, t4, pos);
}

struct QuintGroup {
  m0: u32, m1: u32, m2: u32,
  q0: u32, q1: u32, q2: u32,
  nextPos: u32,
};

fn readQuintGroup(bits: vec4<u32>, startPos: u32, bpv: u32) -> QuintGroup {
  var pos = startPos;
  let m0 = getBits(bits, pos, bpv); pos += bpv;
  var qq = getBits(bits, pos, 3u);  pos += 3u;
  let m1 = getBits(bits, pos, bpv); pos += bpv;
  qq |= getBits(bits, pos, 2u) << 3u; pos += 2u;
  let m2 = getBits(bits, pos, bpv); pos += bpv;
  qq |= getBits(bits, pos, 2u) << 5u; pos += 2u;

  var q0 = 0u;
  var q1 = 0u;
  var q2 = 0u;
  let b12 = (qq >> 1u) & 3u;
  let b56 = (qq >> 5u) & 3u;
  if (b12 == 3u && b56 == 0u) {
    q0 = 4u;
    q1 = 4u;
    let b0 = qq & 1u;
    let b3 = (qq >> 3u) & 1u;
    let b4 = (qq >> 4u) & 1u;
    q2 = (b0 << 2u) | ((b4 & (1u - b0)) << 1u) | (b3 & (1u - b0));
  } else {
    var c = 0u;
    if (b12 == 3u) {
      q2 = 4u;
      c = (((qq >> 3u) & 3u) << 3u) | (((~b56) & 3u) << 1u) | (qq & 1u);
    } else {
      q2 = b56;
      c = qq & 31u;
    }
    if ((c & 7u) == 5u) {
      q1 = 4u;
      q0 = (c >> 3u) & 3u;
    } else {
      q1 = (c >> 3u) & 3u;
      q0 = c & 7u;
    }
  }
  return QuintGroup(m0, m1, m2, q0, q1, q2, pos);
}

fn bitTransferSigned(a: i32, b: i32) -> vec2<i32> {
  let nb = (b >> 1u) | (a & 0x80);
  var na = (a >> 1u) & 0x3f;
  if ((na & 0x20) != 0) { na -= 0x40; }
  return vec2<i32>(na, nb);
}

fn clampColor(r: i32, g: i32, b: i32, a: i32) -> vec4<u32> {
  return vec4<u32>(
    u32(clamp(r, 0, 255)),
    u32(clamp(g, 0, 255)),
    u32(clamp(b, 0, 255)),
    u32(clamp(a, 0, 255))
  );
}

fn blueContract(r: i32, g: i32, b: i32, a: i32) -> vec4<u32> {
  return clampColor((r + b) >> 1u, (g + b) >> 1u, b, a);
}

fn hash52(pin: u32) -> u32 {
  var x = pin;
  x ^= x >> 15u;
  x -= x << 17u;
  x += x << 7u;
  x += x << 4u;
  x ^= x >> 5u;
  x += x << 16u;
  x ^= x >> 7u;
  x ^= x >> 3u;
  x ^= x << 6u;
  x ^= x >> 17u;
  return x;
}

fn select2dPartition(seedIn: u32, xin: u32, yin: u32, partCount: u32, smallBlock: bool) -> u32 {
  if (partCount == 1u) { return 0u; }
  var x = xin;
  var y = yin;
  if (smallBlock) {
    x <<= 1u;
    y <<= 1u;
  }
  let seed = seedIn + (partCount - 1u) * 1024u;
  let rnum = hash52(seed);
  var s1 = rnum & 0xfu;
  var s2 = (rnum >> 4u) & 0xfu;
  var s3 = (rnum >> 8u) & 0xfu;
  var s4 = (rnum >> 12u) & 0xfu;
  var s5 = (rnum >> 16u) & 0xfu;
  var s6 = (rnum >> 20u) & 0xfu;
  var s7 = (rnum >> 24u) & 0xfu;
  var s8 = (rnum >> 28u) & 0xfu;

  s1 = (s1 * s1) & 0xffu;
  s2 = (s2 * s2) & 0xffu;
  s3 = (s3 * s3) & 0xffu;
  s4 = (s4 * s4) & 0xffu;
  s5 = (s5 * s5) & 0xffu;
  s6 = (s6 * s6) & 0xffu;
  s7 = (s7 * s7) & 0xffu;
  s8 = (s8 * s8) & 0xffu;

  var sh1 = 0u;
  var sh2 = 0u;
  if ((seed & 1u) != 0u) {
    sh1 = select(5u, 4u, (seed & 2u) != 0u);
    sh2 = select(5u, 6u, partCount == 3u);
  } else {
    sh1 = select(5u, 6u, partCount == 3u);
    sh2 = select(5u, 4u, (seed & 2u) != 0u);
  }
  s1 >>= sh1; s2 >>= sh2;
  s3 >>= sh1; s4 >>= sh2;
  s5 >>= sh1; s6 >>= sh2;
  s7 >>= sh1; s8 >>= sh2;

  let a = (s1 * x + s2 * y + (rnum >> 14u)) & 0x3fu;
  let b = (s3 * x + s4 * y + (rnum >> 10u)) & 0x3fu;
  var c = (s5 * x + s6 * y + (rnum >> 6u)) & 0x3fu;
  var d = (s7 * x + s8 * y + (rnum >> 2u)) & 0x3fu;
  if (partCount < 4u) { d = 0u; }
  if (partCount < 3u) { c = 0u; }
  if (a >= b && a >= c && a >= d) { return 0u; }
  if (b >= c && b >= d) { return 1u; }
  if (c >= d) { return 2u; }
  return 3u;
}

fn packRGBA(c: vec4<u32>) -> u32 {
  return (c.r & 0xffu) | ((c.g & 0xffu) << 8u) | ((c.b & 0xffu) << 16u) | ((c.a & 0xffu) << 24u);
}

fn fillBlock(bx: u32, by: u32, packed: u32) {
  let bs = p.blockSize;
  let ox = bx * bs;
  let oy = by * bs;
  for (var j = 0u; j < bs; j++) {
    let py = oy + j;
    if (py >= p.height) { break; }
    let row = py * p.outStrideWords;
    for (var i = 0u; i < bs; i++) {
      let px = ox + i;
      if (px >= p.width) { break; }
      dst[row + px] = packed;
    }
  }
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let bx = id.x;
  let by = id.y;
  if (bx >= p.blocksX || by >= p.blocksY) { return; }

  let base = by * p.pitchWords + bx * 4u;
  let raw = vec4<u32>(src[base], src[base + 1u], src[base + 2u], src[base + 3u]);
  let errColor = packRGBA(vec4<u32>(255u, 0u, 255u, 255u));

  let modeBits = raw.x & 0x7ffu;
  // Void-extent block check.
  if ((modeBits & 0x1ffu) == 0x1fcu) {
    let hdr = (modeBits & 0x200u) != 0u;
    let b10 = (modeBits & 0x400u) != 0u;
    let b11 = ((raw.x >> 11u) & 1u) != 0u;
    if (!b10 || !b11 || hdr) {
      fillBlock(bx, by, errColor);
      return;
    }
    let r = (raw.z >> 8u) & 0xffu;
    let g = (raw.z >> 24u) & 0xffu;
    let b = (raw.w >> 8u) & 0xffu;
    let a = (raw.w >> 24u) & 0xffu;
    fillBlock(bx, by, packRGBA(vec4<u32>(r, g, b, a)));
    return;
  }

  if ((modeBits & 0xfu) == 0u) {
    fillBlock(bx, by, errColor);
    return;
  }
  if ((modeBits & 0x3u) == 0u && (modeBits & 0x1c0u) == 0x1c0u) {
    fillBlock(bx, by, errColor);
    return;
  }

  var blkLayout = 0u;
  if ((modeBits & 0x3u) != 0u) {
    if ((modeBits & 0x8u) != 0u) {
      if ((modeBits & 0x4u) != 0u) {
        blkLayout = select(3u, 4u, (modeBits & 0x100u) != 0u);
      } else {
        blkLayout = 2u;
      }
    } else {
      blkLayout = select(0u, 1u, (modeBits & 0x4u) != 0u);
    }
  } else {
    if ((modeBits & 0x100u) != 0u) {
      if ((modeBits & 0x80u) != 0u) {
        blkLayout = select(7u, 8u, (modeBits & 0x20u) != 0u);
      } else {
        blkLayout = 9u;
      }
    } else {
      blkLayout = select(5u, 6u, (modeBits & 0x80u) != 0u);
    }
  }

  var rVal = (modeBits & 0x10u) >> 4u;
  if (blkLayout < 5u) {
    rVal |= (modeBits & 0x3u) << 1u;
  } else {
    rVal |= (modeBits & 0xcu) >> 1u;
  }

  var gw = 0u;
  var gh = 0u;
  let ma = (modeBits >> 5u) & 3u;
  let mb = (modeBits >> 7u) & 3u;
  switch (blkLayout) {
    case 0u: { gw = mb + 4u; gh = ma + 2u; }
    case 1u: { gw = mb + 8u; gh = ma + 2u; }
    case 2u: { gw = ma + 2u; gh = mb + 8u; }
    case 3u: { gw = ma + 2u; gh = (mb & 1u) + 6u; }
    case 4u: { gw = (mb & 1u) + 2u; gh = ma + 2u; }
    case 5u: { gw = 12u; gh = ma + 2u; }
    case 6u: { gw = ma + 2u; gh = 12u; }
    case 7u: { gw = 6u; gh = 10u; }
    case 8u: { gw = 10u; gh = 6u; }
    default: { gw = ma + 6u; gh = ((modeBits >> 9u) & 3u) + 6u; }
  }

  let bs = p.blockSize;
  let isDualPlane = (blkLayout != 9u) && ((modeBits & 0x400u) != 0u);
  let highPrec = (blkLayout != 9u) && ((modeBits & 0x200u) != 0u);
  let maxWeightsLo = array<u32, 6>(1u, 2u, 3u, 4u, 5u, 7u);
  let maxWeightsHi = array<u32, 6>(9u, 11u, 15u, 19u, 23u, 31u);
  let maxWeight = select(maxWeightsLo[rVal - 2u], maxWeightsHi[rVal - 2u], highPrec);

  let planeScale = select(1u, 2u, isDualPlane);
  let numWeightVals = gw * gh * planeScale;
  if (gw > bs || gh > bs || numWeightVals > 64u) {
    fillBlock(bx, by, errColor);
    return;
  }

  let wEncIdx = weightEncIndex(maxWeight);
  let wEncType = ENC_TYPE[wEncIdx];
  let wEncBits = ENC_BITS[wEncIdx];
  let nWeightBits = biseBitLength(wEncType, wEncBits, numWeightVals);
  if (nWeightBits < 24u || nWeightBits > 96u) {
    fillBlock(bx, by, errColor);
    return;
  }

  var pos = 11u;
  let nPartitions = getBits(raw, pos, 2u) + 1u;
  pos += 2u;
  if (nPartitions == 4u && isDualPlane) {
    fillBlock(bx, by, errColor);
    return;
  }

  var endpointMods = array<u32, 4>(0u, 0u, 0u, 0u);
  var partitionIndex = 0u;
  var baseCem = 0u;
  if (nPartitions == 1u) {
    endpointMods[0] = getBits(raw, pos, 4u);
    pos += 4u;
  } else {
    partitionIndex = getBits(raw, pos, 10u);
    pos += 10u;
    baseCem = getBits(raw, pos, 6u);
    pos += 6u;
  }

  let baseMode = baseCem & 3u;
  var extraCemBits = 0u;
  if (baseMode != 0u) {
    if (nPartitions == 2u) { extraCemBits = 2u; }
    else if (nPartitions == 3u) { extraCemBits = 5u; }
    else { extraCemBits = 8u; }
  }
  let planeSelBits = select(0u, 2u, isDualPlane);
  let nonColorBits = nWeightBits + pos + extraCemBits + planeSelBits;
  if (nonColorBits >= 128u) {
    fillBlock(bx, by, errColor);
    return;
  }

  let colorDataBits = 128u - nonColorBits;
  let endpointData = extract128(raw, pos, colorDataBits);
  pos += colorDataBits;

  let planeIdx = getBits(raw, pos, planeSelBits);
  pos += planeSelBits;

  if (baseMode != 0u) {
    let extraCem = getBits(raw, pos, extraCemBits);
    var cem = ((extraCem << 6u) | baseCem) >> 2u;
    var cFlags = array<u32, 4>(0u, 0u, 0u, 0u);
    for (var i = 0u; i < nPartitions; i++) {
      cFlags[i] = cem & 1u;
      cem >>= 1u;
    }
    var mVals = array<u32, 4>(0u, 0u, 0u, 0u);
    for (var i = 0u; i < nPartitions; i++) {
      mVals[i] = cem & 3u;
      cem >>= 2u;
    }
    for (var i = 0u; i < nPartitions; i++) {
      var em = baseMode;
      if (cFlags[i] == 0u) { em -= 1u; }
      endpointMods[i] = (em << 2u) | mVals[i];
    }
  } else if (nPartitions > 1u) {
    let cem = baseCem >> 2u;
    for (var i = 0u; i < nPartitions; i++) {
      endpointMods[i] = cem;
    }
  }

  var nValues = 0u;
  for (var i = 0u; i < nPartitions; i++) {
    nValues += ((endpointMods[i] >> 2u) + 1u) << 1u;
  }
  if (nValues > 18u || (nValues * 13u + 4u) / 5u > colorDataBits) {
    fillBlock(bx, by, errColor);
    return;
  }

  // Pick largest color BISE encoding fitting inside colorDataBits.
  var cEncIdx = 0u;
  for (var k = 1u; k < 22u; k++) {
    if (biseBitLength(ENC_TYPE[k], ENC_BITS[k], nValues) <= colorDataBits) {
      cEncIdx = k;
    } else {
      break;
    }
  }
  let cEncType = ENC_TYPE[cEncIdx];
  let cEncBits = ENC_BITS[cEncIdx];

  var colorVals = array<u32, 18>(0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u,0u);
  var cpos = 0u;
  if (cEncType == 0u) {
    for (var i = 0u; i < nValues; i++) {
      colorVals[i] = replicateBits(getBits(endpointData, cpos, cEncBits), cEncBits, 8u);
      cpos += cEncBits;
    }
  } else if (cEncType == 1u) {
    var i = 0u;
    while (i < nValues) {
      let g = readTritGroup(endpointData, cpos, cEncBits);
      cpos = g.nextPos;
      if (i < nValues) { colorVals[i] = decodeTritColor(g.t0, g.m0, cEncBits); i++; }
      if (i < nValues) { colorVals[i] = decodeTritColor(g.t1, g.m1, cEncBits); i++; }
      if (i < nValues) { colorVals[i] = decodeTritColor(g.t2, g.m2, cEncBits); i++; }
      if (i < nValues) { colorVals[i] = decodeTritColor(g.t3, g.m3, cEncBits); i++; }
      if (i < nValues) { colorVals[i] = decodeTritColor(g.t4, g.m4, cEncBits); i++; }
    }
  } else {
    var i = 0u;
    while (i < nValues) {
      let g = readQuintGroup(endpointData, cpos, cEncBits);
      cpos = g.nextPos;
      if (i < nValues) { colorVals[i] = decodeQuintColor(g.q0, g.m0, cEncBits); i++; }
      if (i < nValues) { colorVals[i] = decodeQuintColor(g.q1, g.m1, cEncBits); i++; }
      if (i < nValues) { colorVals[i] = decodeQuintColor(g.q2, g.m2, cEncBits); i++; }
    }
  }

  // Compute endpoint pairs for each partition.
  var ep0 = array<vec4<u32>, 4>(vec4<u32>(0u), vec4<u32>(0u), vec4<u32>(0u), vec4<u32>(0u));
  var ep1 = array<vec4<u32>, 4>(vec4<u32>(0u), vec4<u32>(0u), vec4<u32>(0u), vec4<u32>(0u));
  var ci = 0u;
  for (var part = 0u; part < nPartitions; part++) {
    let em = endpointMods[part];
    switch (em) {
      case 0u: {
        let v0 = i32(colorVals[ci]); let v1 = i32(colorVals[ci + 1u]); ci += 2u;
        ep0[part] = clampColor(v0, v0, v0, 255);
        ep1[part] = clampColor(v1, v1, v1, 255);
      }
      case 1u: {
        let v0 = i32(colorVals[ci]); let v1 = i32(colorVals[ci + 1u]); ci += 2u;
        let l0 = (v0 >> 2u) | (v1 & 0xc0);
        let l1 = min(l0 + (v1 & 0x3f), 255);
        ep0[part] = clampColor(l0, l0, l0, 255);
        ep1[part] = clampColor(l1, l1, l1, 255);
      }
      case 4u: {
        let v0 = i32(colorVals[ci]); let v1 = i32(colorVals[ci + 1u]);
        let v2 = i32(colorVals[ci + 2u]); let v3 = i32(colorVals[ci + 3u]); ci += 4u;
        ep0[part] = clampColor(v0, v0, v0, v2);
        ep1[part] = clampColor(v1, v1, v1, v3);
      }
      case 5u: {
        var v0 = i32(colorVals[ci]); var v1 = i32(colorVals[ci + 1u]);
        var v2 = i32(colorVals[ci + 2u]); var v3 = i32(colorVals[ci + 3u]); ci += 4u;
        let t0 = bitTransferSigned(v1, v0); v1 = t0.x; v0 = t0.y;
        let t1 = bitTransferSigned(v3, v2); v3 = t1.x; v2 = t1.y;
        ep0[part] = clampColor(v0, v0, v0, v2);
        ep1[part] = clampColor(v0 + v1, v0 + v1, v0 + v1, v2 + v3);
      }
      case 6u: {
        let v0 = i32(colorVals[ci]); let v1 = i32(colorVals[ci + 1u]);
        let v2 = i32(colorVals[ci + 2u]); let v3 = i32(colorVals[ci + 3u]); ci += 4u;
        ep0[part] = clampColor((v0 * v3) >> 8u, (v1 * v3) >> 8u, (v2 * v3) >> 8u, 255);
        ep1[part] = clampColor(v0, v1, v2, 255);
      }
      case 8u: {
        let v0 = i32(colorVals[ci]); let v1 = i32(colorVals[ci + 1u]);
        let v2 = i32(colorVals[ci + 2u]); let v3 = i32(colorVals[ci + 3u]);
        let v4 = i32(colorVals[ci + 4u]); let v5 = i32(colorVals[ci + 5u]); ci += 6u;
        if (v1 + v3 + v5 >= v0 + v2 + v4) {
          ep0[part] = clampColor(v0, v2, v4, 255);
          ep1[part] = clampColor(v1, v3, v5, 255);
        } else {
          ep0[part] = blueContract(v1, v3, v5, 255);
          ep1[part] = blueContract(v0, v2, v4, 255);
        }
      }
      case 9u: {
        var v0 = i32(colorVals[ci]); var v1 = i32(colorVals[ci + 1u]);
        var v2 = i32(colorVals[ci + 2u]); var v3 = i32(colorVals[ci + 3u]);
        var v4 = i32(colorVals[ci + 4u]); var v5 = i32(colorVals[ci + 5u]); ci += 6u;
        let t0 = bitTransferSigned(v1, v0); v1 = t0.x; v0 = t0.y;
        let t1 = bitTransferSigned(v3, v2); v3 = t1.x; v2 = t1.y;
        let t2 = bitTransferSigned(v5, v4); v5 = t2.x; v4 = t2.y;
        if (v1 + v3 + v5 >= 0) {
          ep0[part] = clampColor(v0, v2, v4, 255);
          ep1[part] = clampColor(v0 + v1, v2 + v3, v4 + v5, 255);
        } else {
          ep0[part] = blueContract(v0 + v1, v2 + v3, v4 + v5, 255);
          ep1[part] = blueContract(v0, v2, v4, 255);
        }
      }
      case 10u: {
        let v0 = i32(colorVals[ci]); let v1 = i32(colorVals[ci + 1u]);
        let v2 = i32(colorVals[ci + 2u]); let v3 = i32(colorVals[ci + 3u]);
        let v4 = i32(colorVals[ci + 4u]); let v5 = i32(colorVals[ci + 5u]); ci += 6u;
        ep0[part] = clampColor((v0 * v3) >> 8u, (v1 * v3) >> 8u, (v2 * v3) >> 8u, v4);
        ep1[part] = clampColor(v0, v1, v2, v5);
      }
      case 12u: {
        let v0 = i32(colorVals[ci]); let v1 = i32(colorVals[ci + 1u]);
        let v2 = i32(colorVals[ci + 2u]); let v3 = i32(colorVals[ci + 3u]);
        let v4 = i32(colorVals[ci + 4u]); let v5 = i32(colorVals[ci + 5u]);
        let v6 = i32(colorVals[ci + 6u]); let v7 = i32(colorVals[ci + 7u]); ci += 8u;
        if (v1 + v3 + v5 >= v0 + v2 + v4) {
          ep0[part] = clampColor(v0, v2, v4, v6);
          ep1[part] = clampColor(v1, v3, v5, v7);
        } else {
          ep0[part] = blueContract(v1, v3, v5, v7);
          ep1[part] = blueContract(v0, v2, v4, v6);
        }
      }
      case 13u: {
        var v0 = i32(colorVals[ci]); var v1 = i32(colorVals[ci + 1u]);
        var v2 = i32(colorVals[ci + 2u]); var v3 = i32(colorVals[ci + 3u]);
        var v4 = i32(colorVals[ci + 4u]); var v5 = i32(colorVals[ci + 5u]);
        var v6 = i32(colorVals[ci + 6u]); var v7 = i32(colorVals[ci + 7u]); ci += 8u;
        let t0 = bitTransferSigned(v1, v0); v1 = t0.x; v0 = t0.y;
        let t1 = bitTransferSigned(v3, v2); v3 = t1.x; v2 = t1.y;
        let t2 = bitTransferSigned(v5, v4); v5 = t2.x; v4 = t2.y;
        let t3 = bitTransferSigned(v7, v6); v7 = t3.x; v6 = t3.y;
        if (v1 + v3 + v5 >= 0) {
          ep0[part] = clampColor(v0, v2, v4, v6);
          ep1[part] = clampColor(v0 + v1, v2 + v3, v4 + v5, v6 + v7);
        } else {
          ep0[part] = blueContract(v0 + v1, v2 + v3, v4 + v5, v6 + v7);
          ep1[part] = blueContract(v0, v2, v4, v6);
        }
      }
      default: {
        let cnt = ((em >> 2u) + 1u) << 1u;
        ci += cnt;
        ep0[part] = vec4<u32>(255u, 0u, 255u, 255u);
        ep1[part] = vec4<u32>(255u, 0u, 255u, 255u);
      }
    }
  }

  // Decode bit-reversed texel weights.
  let revRaw = vec4<u32>(
    reverseBits(raw.w), reverseBits(raw.z), reverseBits(raw.y), reverseBits(raw.x)
  );
  let weightBits = mask128(revRaw, nWeightBits);
  var unq: array<u32, 64>;
  var wpos = 0u;
  if (wEncType == 0u) {
    for (var i = 0u; i < numWeightVals; i++) {
      var w = replicateBits(getBits(weightBits, wpos, wEncBits), wEncBits, 6u);
      wpos += wEncBits;
      if (w > 32u) { w += 1u; }
      unq[i] = w;
    }
  } else if (wEncType == 1u) {
    var i = 0u;
    while (i < numWeightVals) {
      let g = readTritGroup(weightBits, wpos, wEncBits);
      wpos = g.nextPos;
      var vals = array<u32, 5>(
        decodeTritWeight(g.t0, g.m0, wEncBits),
        decodeTritWeight(g.t1, g.m1, wEncBits),
        decodeTritWeight(g.t2, g.m2, wEncBits),
        decodeTritWeight(g.t3, g.m3, wEncBits),
        decodeTritWeight(g.t4, g.m4, wEncBits)
      );
      for (var k = 0u; k < 5u && i < numWeightVals; k++) {
        var w = vals[k];
        if (w > 32u) { w += 1u; }
        unq[i] = w;
        i++;
      }
    }
  } else {
    var i = 0u;
    while (i < numWeightVals) {
      let g = readQuintGroup(weightBits, wpos, wEncBits);
      wpos = g.nextPos;
      var vals = array<u32, 3>(
        decodeQuintWeight(g.q0, g.m0, wEncBits),
        decodeQuintWeight(g.q1, g.m1, wEncBits),
        decodeQuintWeight(g.q2, g.m2, wEncBits)
      );
      for (var k = 0u; k < 3u && i < numWeightVals; k++) {
        var w = vals[k];
        if (w > 32u) { w += 1u; }
        unq[i] = w;
        i++;
      }
    }
  }

  let ds = (1024u + (bs / 2u)) / (bs - 1u);
  let dt = ds;
  let gridCount = gw * gh;
  let smallBlock = (bs * bs) < 32u;
  let ox = bx * bs;
  let oy = by * bs;

  for (var j = 0u; j < bs; j++) {
    let py = oy + j;
    if (py >= p.height) { break; }
    let row = py * p.outStrideWords;
    let ct = dt * j;
    let gt = (ct * (gh - 1u) + 32u) >> 6u;
    let jt = gt >> 4u;
    let ft = gt & 0xfu;
    for (var i = 0u; i < bs; i++) {
      let px = ox + i;
      if (px >= p.width) { break; }
      let cs = ds * i;
      let gs = (cs * (gw - 1u) + 32u) >> 6u;
      let js = gs >> 4u;
      let fs = gs & 0xfu;

      let w11 = (fs * ft + 8u) >> 4u;
      let w10 = ft - w11;
      let w01 = fs - w11;
      let w00 = 16u + w11 - fs - ft;
      let v0 = js + jt * gw;

      var wt0 = 0u;
      var wt1 = 0u;
      {
        let p00 = select(0u, unq[min(planeScale * v0, 63u)], v0 < gridCount);
        let p01 = select(0u, unq[min(planeScale * (v0 + 1u), 63u)], v0 + 1u < gridCount);
        let p10 = select(0u, unq[min(planeScale * (v0 + gw), 63u)], v0 + gw < gridCount);
        let p11 = select(0u, unq[min(planeScale * (v0 + gw + 1u), 63u)], v0 + gw + 1u < gridCount);
        wt0 = (p00 * w00 + p01 * w01 + p10 * w10 + p11 * w11 + 8u) >> 4u;
      }
      if (isDualPlane) {
        let p00 = select(0u, unq[min(1u + 2u * v0, 63u)], v0 < gridCount);
        let p01 = select(0u, unq[min(1u + 2u * (v0 + 1u), 63u)], v0 + 1u < gridCount);
        let p10 = select(0u, unq[min(1u + 2u * (v0 + gw), 63u)], v0 + gw < gridCount);
        let p11 = select(0u, unq[min(1u + 2u * (v0 + gw + 1u), 63u)], v0 + gw + 1u < gridCount);
        wt1 = (p00 * w00 + p01 * w01 + p10 * w10 + p11 * w11 + 8u) >> 4u;
      }

      let part = select2dPartition(partitionIndex, i, j, nPartitions, smallBlock);
      let c0 = ep0[part] * 0x101u;
      let c1 = ep1[part] * 0x101u;
      var wvec = vec4<u32>(wt0);
      if (isDualPlane) {
        let pchan = planeIdx & 3u;
        if (pchan == 0u) { wvec.x = wt1; }
        else if (pchan == 1u) { wvec.y = wt1; }
        else if (pchan == 2u) { wvec.z = wt1; }
        else { wvec.w = wt1; }
      }
      let interp = (c0 * (vec4<u32>(64u) - wvec) + c1 * wvec + vec4<u32>(32u)) >> vec4<u32>(6u);
      let outc = (interp * 255u + vec4<u32>(32767u)) >> vec4<u32>(16u);
      dst[row + px] = packRGBA(outc);
    }
  }
}
`;

export function gpuAstcDecoder(gpu) {
  let pipeline = null;
  const maxStorage = gpu.limits?.maxStorageBufferBindingSize ?? (128 << 20);
  // Pre-compile the 900-line ASTC compute shader asynchronously at startup on
  // non-ASTC GPUs (NVIDIA/AMD/Intel desktop PCs) so the first compressed
  // texture upload never stalls the GPU thread.
  if (gpu?.createComputePipelineAsync && !gpu.features?.has?.('texture-compression-astc')) {
    try {
      const module = gpu.createShaderModule({ code: astcDecodeWGSL });
      gpu.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } })
        .then((p) => { pipeline ??= p; })
        .catch(() => {});
    } catch {}
  }
  return function decodeGpu(encoder, source, w, h, pitch, image, block, scratch, reserve) {
    if (block !== 4 && block !== 8) return false;
    if (w < 1 || w > 4096 || h < 1 || h > 4096) return false;
    const blocksX = Math.ceil(w / block);
    const blocksY = Math.ceil(h / block);
    const row = blocksX * 16;
    if (pitch < row || pitch % 16 !== 0 || pitch * (blocksY - 1) + row !== source.length) return false;
    const bytesPerRow = Math.ceil(w / 64) * 256;
    const outSize = bytesPerRow * h;
    const srcSize = Math.ceil(source.length / 4) * 4;
    if (srcSize > maxStorage || outSize > maxStorage || !gpu.createComputePipeline) return false;

    pipeline ??= gpu.createComputePipeline({
      layout: 'auto',
      compute: { module: gpu.createShaderModule({ code: astcDecodeWGSL }), entryPoint: 'main' }
    });

    reserve(srcSize + outSize + 32);
    const srcBuf = gpu.createBuffer({ size: srcSize, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const dstBuf = gpu.createBuffer({ size: outSize, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const params = gpu.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM, mappedAtCreation: true });
    scratch.push(srcBuf, dstBuf, params);

    gpu.queue.writeBuffer(srcBuf, 0, source);
    new Uint32Array(params.getMappedRange()).set([
      w, h, block, blocksX, blocksY, pitch >>> 2, bytesPerRow >>> 2, 0
    ]);
    params.unmap();

    const group = gpu.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: srcBuf } },
        { binding: 1, resource: { buffer: dstBuf } },
        { binding: 2, resource: { buffer: params } }
      ]
    });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(blocksX / 8), Math.ceil(blocksY / 8));
    pass.end();
    encoder.copyBufferToTexture({ buffer: dstBuf, bytesPerRow }, image, [w, h, 1]);
    return true;
  };
}
