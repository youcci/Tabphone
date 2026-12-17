const LUMA_LEAF:u64=0x1845bb5f8;
static LUMA_GPU: AtomicU32=AtomicU32::new(0);
static LUMA_LOCAL: AtomicU32=AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_luma_pixels()->u64{
    (u64::from(LUMA_GPU.load(Ordering::Relaxed))<<32)|u64::from(LUMA_LOCAL.load(Ordering::Relaxed))
}
fn luma_table()->&'static (Vec<u32>,bool) {
    use crate::composite::{LUMA_ENTRIES,luma_weights};
    static TABLE:std::sync::OnceLock<(Vec<u32>,bool)>=std::sync::OnceLock::new();
    TABLE.get_or_init(||{
        let mut data=vec![0u32;LUMA_ENTRIES];
        data[0]=256;
        // SAFETY: the first word supplies the scale. The output is
        // exactly one u32 per table entry, with no guest data attached.
        let gpu=unsafe{blend_over(data.as_mut_ptr().cast::<u8>(),LUMA_ENTRIES,9)}!=0;
        if !gpu{
            for (i,w) in data.iter_mut().enumerate(){*w=luma_weights(i as u32);}
        }
        (data,gpu)
    })
}

