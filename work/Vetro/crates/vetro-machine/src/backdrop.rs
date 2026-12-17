//! Observe a verified QuartzCore source-over draw before it obscures the
//! background. Only samples landing on this swap's BGRA display pages with
//! a matching final material can leave Wasm. Never export guest addresses.
use std::collections::HashMap;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};

const LIMIT: usize = 131072;
const CELL: usize = 8;
const COLORS: [u32; 5] = [0xfff2f2f7, 0xff1c1c1e, 0xff636366, 0xff3a3a3c, 0xffd1d1d6];

#[derive(Clone, Copy)]
struct Sample {
    physical: u64,
    foreground: u32,
    background: u32,
}

#[derive(Default)]
pub(crate) struct Capture {
    samples: Vec<Sample>,
    overflow: bool,
}

static ENABLED: AtomicBool = AtomicBool::new(false);
static CURRENT: Mutex<Capture> = Mutex::new(Capture { samples: Vec::new(), overflow: false });

pub fn enable(on: bool) {
    ENABLED.store(on, Ordering::Release);
    if !on {
        crate::material::reset();
        *CURRENT.lock().unwrap() = Capture::default();
    }
}

pub(crate) fn enabled() -> bool {
    ENABLED.load(Ordering::Acquire)
}

pub(crate) fn take() -> Capture {
    crate::material::reset();
    std::mem::take(&mut *CURRENT.lock().unwrap())
}

fn pixel(data: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(data[i..i + 4].try_into().unwrap())
}

// The inputs have already passed the vImage descriptor, overlap, code and
// RAM checks. Each physical span is preflighted for the forthcoming write.
pub(crate) fn observe(writes: &[(u64, usize)], pair: &[u8]) {
    if !ENABLED.load(Ordering::Acquire) {
        return;
    }
    let mut guard = None;
    for_each_sample(writes, pair, |s| {
        let c = guard.get_or_insert_with(|| CURRENT.lock().unwrap());
        if ENABLED.load(Ordering::Relaxed) {
            c.push(s);
        }
    });
}

fn for_each_sample(writes: &[(u64, usize)], pair: &[u8], mut emit: impl FnMut(Sample)) {
    let (fg, bg) = pair.split_at(pair.len() / 2);
    let mut offset = 0;
    for &(pa, len) in writes {
        if (pa as usize | len) & 3 != 0 || len > fg.len() - offset {
            return;
        }
        let first = (CELL * 2).wrapping_sub(pa as usize) & (CELL * 4 - 1);
        for j in (first..len).step_by(CELL * 4) {
            let foreground = pixel(fg, offset + j);
            if !COLORS.contains(&foreground) {
                continue;
            }
            let background = pixel(bg, offset + j);
            if background >> 24 == 255 && !COLORS.contains(&background) {
                emit(Sample { physical: pa + j as u64, foreground, background });
            }
        }
        offset += len;
    }
}

impl Capture {
    fn push(&mut self, sample: Sample) {
        if self.samples.len() == LIMIT {
            self.overflow = true;
        } else {
            self.samples.push(sample);
        }
    }

    pub(crate) fn active(&self) -> bool {
        !self.samples.is_empty() && !self.overflow
    }

    // One RGBA texel per 8x8 screen cell. A zero tag is a hole. Nonzero
    // tags identify the exact system fill, including dark and light variants.
    // The resulting sparse field is filtered by WebGPU, never shown directly.
    pub(crate) fn resolve(
        &self,
        pages: &HashMap<u64, usize>,
        pixels: &[u8],
        w: usize,
        h: usize,
        stride: usize,
    ) -> Option<Vec<u8>> {
        if !self.active() || pages.is_empty() || w == 0 || h == 0 || stride < w * 4 {
            return None;
        }
        let pitch = w.div_ceil(CELL);
        let mut field = Vec::new();
        let mut distance = Vec::new();
        for sample in &self.samples {
            let Some(&start) = pages.get(&(sample.physical >> 12)) else { continue };
            let Some(i) = start.checked_add(sample.physical as usize & 4095) else { continue };
            let x = i % stride / 4;
            let y = i / stride;
            if x >= w || y >= h || i & 3 != 0 || i + 4 > pixels.len() || pixel(pixels, i) != sample.foreground
            {
                continue;
            }
            let Some(kind) = COLORS.iter().position(|&c| c == sample.foreground) else { continue };
            let [b, g, r, _] = sample.background.to_le_bytes();
            // The control overlay dims content by 7/8 before drawing tiles.
            if kind == 2 && r.max(g).max(b) > 36 {
                continue;
            }
            if field.is_empty() {
                field.resize(pitch * h.div_ceil(CELL) * 4, 0);
                distance.resize(field.len() / 4, u8::MAX);
            }
            // The browser validates against the centre of each cell.
            // Worker scheduling used to select whichever row finished last,
            // causing different backdrop colors at high-contrast boundaries.
            let cell = (y / CELL) * pitch + x / CELL;
            let dy = (y % CELL).abs_diff(CELL / 2) as u8;
            let rank = 2 * dy + u8::from(y % CELL < CELL / 2);
            if rank > distance[cell] {
                continue;
            }
            distance[cell] = rank;
            let j = cell * 4;
            field[j..j + 4].copy_from_slice(&[r, g, b, kind as u8 + 1]);
        }
        (!field.is_empty()).then_some(field)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_is_opt_in_and_per_swap() {
        let mut pair = [0; 64];
        pair[16..20].copy_from_slice(&COLORS[0].to_le_bytes());
        pair[48..52].copy_from_slice(&0xff472819u32.to_le_bytes());
        enable(false);
        assert!(!enabled());
        observe(&[(0, 32)], &pair);
        assert!(!take().active());
        enable(true);
        assert!(enabled());
        observe(&[(0, 32)], &pair);
        assert!(take().active());
        assert!(!take().active());
        observe(&[(0, 32)], &pair);
        enable(false);
        assert!(!take().active());
    }

    #[test]
    fn splits_at_physical_pages_and_rejects_other_destinations() {
        let mut pair = vec![0u8; 2 * 64];
        for i in [16usize, 48] {
            pair[i..i + 4].copy_from_slice(&COLORS[0].to_le_bytes());
            pair[64 + i..68 + i].copy_from_slice(&0xffaabbccu32.to_le_bytes());
        }
        let mut c = Capture::default();
        for_each_sample(&[(0x1fe0, 32), (0xa000, 32)], &pair, |s| c.push(s));
        assert_eq!(c.samples.len(), 2);
        let mut image = vec![0; 64];
        image[16..20].copy_from_slice(&COLORS[0].to_le_bytes());
        let pages = HashMap::from([(0xa, 0)]);
        let grid = c.resolve(&pages, &image, 16, 1, 64).unwrap();
        assert_eq!(grid, [0xaa, 0xbb, 0xcc, 1, 0, 0, 0, 0]);
        assert!(c.resolve(&HashMap::from([(0xb, 0)]), &image, 16, 1, 64).is_none());
        assert!(c.resolve(&HashMap::from([(0xa, usize::MAX)]), &image, 16, 1, 64).is_none());
        assert!(c.resolve(&pages, &image, 4, 1, 64).is_none());
        image[16] = 0;
        assert!(c.resolve(&pages, &image, 16, 1, 64).is_none());
    }

    #[test]
    fn prefer_center_samples_over_late_rows() {
        let image = COLORS[0].to_le_bytes().repeat(64);
        let pages = HashMap::from([(0xa, 0)]);
        let mut c = Capture::default();
        for (row, color) in [(0, 0xffaabbcc), (4, 0xff112233), (7, 0xff444444)] {
            c.push(Sample { physical: 0xa010 + row * 32, foreground: COLORS[0], background: color });
        }
        for _ in 0..2 {
            assert_eq!(c.resolve(&pages, &image, 8, 8, 32).unwrap(), [17, 34, 51, 1]);
            c.samples.reverse();
        }
    }

    #[test]
    fn excludes_transparent_or_repeated_fills_and_overflow() {
        let mut pair = [0; 64];
        pair[16..20].copy_from_slice(&COLORS[0].to_le_bytes());
        for bg in [0x00aabbcc, 0x77abcdef, COLORS[0], COLORS[2]] {
            pair[48..52].copy_from_slice(&bg.to_le_bytes());
            for_each_sample(&[(0x1000, 32)], &pair, |_| panic!("unexpected backdrop"));
        }
        let sample = Sample { physical: 16, foreground: COLORS[2], background: 0xfff09040 };
        let mut c = Capture::default();
        c.push(sample);
        let mut image = [0; 32];
        image[16..20].copy_from_slice(&COLORS[2].to_le_bytes());
        let pages = HashMap::from([(0, 0)]);
        assert!(c.resolve(&pages, &image, 8, 1, 32).is_none());
        c.push(Sample { background: 0xff0a0503, ..sample });
        assert_eq!(c.resolve(&pages, &image, 8, 1, 32).unwrap(), [10, 5, 3, 3]);
        for _ in 0..LIMIT {
            c.push(sample);
        }
        assert!(!c.active());
    }
}
