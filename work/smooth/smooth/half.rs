// Round a bounded value to binary16, then widen to binary32. Adding 2^-1
// gives the same 2^-24 spacing for subnormals, including halfway cases.
#[inline]
pub(crate) fn half(x: f32) -> f32 {
    let a = x.abs();
    if a < 1. / 16384. {
        return ((a + 0.5) - 0.5).copysign(x);
    }
    let bits = x.to_bits();
    f32::from_bits((bits + 0xfff + ((bits >> 13) & 1)) & !8191)
}
