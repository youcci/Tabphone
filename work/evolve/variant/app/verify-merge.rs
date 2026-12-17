#[path = "../Vetro/crates/vetro-machine/src/half.rs"]
mod half;
#[path = "../Vetro/crates/vetro-machine/src/merge.rs"]
#[allow(dead_code)]
mod merge;
use std::io::{self, Write};
fn main() {
    let table: Vec<_> = (0..merge::ENTRIES).map(merge::entry).collect();
    // Entry is four 32-bit words in the same order as the WGSL output.
    assert_eq!(size_of::<merge::Entry>(), 16);
    let bytes = unsafe { std::slice::from_raw_parts(table.as_ptr().cast::<u8>(), table.len() * 16) };
    io::stdout().write_all(bytes).unwrap();
}
