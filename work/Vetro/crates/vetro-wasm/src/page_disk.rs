//! A worker-owned external block device with a read-only optional base.
//! The worker saves this state separately alongside the machine snapshot.
//! No host path or persistent storage is associated with this device.
use vetro_platform::virtio::{BLK_SECTOR_SIZE, BlockBackend, BlockError};

#[link(wasm_import_module = "vetro_host")]
unsafe extern "C" {
    fn page_read(id: u32, at: u64, ptr: *mut u8, len: usize);
    fn page_write(id: u32, at: u64, ptr: *const u8, len: usize);
}

pub struct PageDisk(pub u64, pub u32);

impl PageDisk {
    fn offset(&self, sector: u64, len: usize) -> Result<u64, BlockError> {
        let start = sector.checked_mul(BLK_SECTOR_SIZE).ok_or(BlockError::OutOfRange)?;
        if start > self.0 || self.0 - start < len as u64 || !(len as u64).is_multiple_of(BLK_SECTOR_SIZE) {
            return Err(BlockError::OutOfRange);
        }
        Ok(start)
    }
}

impl BlockBackend for PageDisk {
    fn size(&self) -> u64 {
        self.0
    }

    fn read_sectors(&mut self, sector: u64, buf: &mut [u8]) -> Result<(), BlockError> {
        let start = self.offset(sector, buf.len())?;
        // SAFETY: JS fills only this slice, synchronously, without re-entry.
        unsafe { page_read(self.1, start, buf.as_mut_ptr(), buf.len()) };
        Ok(())
    }

    fn write_sectors(&mut self, sector: u64, data: &[u8]) -> Result<(), BlockError> {
        let start = self.offset(sector, data.len())?;
        // SAFETY: JS copies the contents of this slice during the call.
        unsafe { page_write(self.1, start, data.as_ptr(), data.len()) };
        Ok(())
    }

    fn flush(&mut self) -> Result<(), BlockError> {
        Ok(())
    }
}
