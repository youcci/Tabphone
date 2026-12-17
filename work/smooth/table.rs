// Compute invariant parts of the merge once per VM, never block on a
// GPU readback per span. Workers share the unchanging table in Wasm RAM.
static MERGE_GPU: AtomicU32 = AtomicU32::new(0);
static MERGE_LOCAL: AtomicU32 = AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_merge_pixels() -> u64 {
    (u64::from(MERGE_GPU.load(Ordering::Relaxed)) << 32)
        | u64::from(MERGE_LOCAL.load(Ordering::Relaxed))
}
fn merge_table() -> &'static (Vec<crate::merge::Entry>, bool) {
    use crate::merge::{ENTRIES, Entry, entry};
    static TABLE: std::sync::OnceLock<(Vec<Entry>, bool)> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        const { assert!(size_of::<Entry>() == 16); }
        let mut data = vec![Entry::default(); ENTRIES];
        data[0].distance = crate::merge::K;
        // SAFETY: the first word supplies the scale. All four 32-bit
        // outputs per entry have valid representations for any bit pattern.
        let gpu = unsafe { blend_over(data.as_mut_ptr().cast::<u8>(), ENTRIES, 8) } != 0;
        if !gpu {
            for (i, slot) in data.iter_mut().enumerate() {
                *slot = entry(i);
            }
        }
        (data, gpu)
    })
}

