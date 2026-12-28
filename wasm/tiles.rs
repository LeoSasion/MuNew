//! Exact 128x128 -> 256x256 RGBA tile resampling. No allocator or JS imports.
#![no_std]

const SIDE: usize = 128;
const PIXELS: usize = SIDE * SIDE;

#[unsafe(no_mangle)]
pub static mut INPUT: [u32; PIXELS] = [0; PIXELS];
#[unsafe(no_mangle)]
pub static mut OUTPUT: [u32; PIXELS * 4] = [0; PIXELS * 4];

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

// At 2x, texel-centre bilinear weights are exactly 9, 3, 3, 1 over 16.
// Treat two channels as separate 16-bit lanes. Each sum fits in 12 bits.
const MASK: u32 = 0x00ff_00ff;
fn pair(a: u32, b: u32, c: u32, d: u32) -> u32 {
    let sum = (a & MASK) * 9 + ((b & MASK) + (c & MASK)) * 3 + (d & MASK);
    ((sum + 0x0008_0008) >> 4) & MASK
}

/// # Safety
/// One worker owns this instance. JS fills INPUT before calling, then copies
/// OUTPUT out synchronously. The module never calls out to the host.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn upscale(linear: bool) {
    let src = unsafe { &*(&raw const INPUT) };
    let dst = unsafe { &mut *(&raw mut OUTPUT) };
    for y in 0..SIDE * 2 {
        let row = (y / 2) * SIDE;
        // Left/up for the first pixel of each pair, right/down for the second.
        let adj = ((y / 2 + SIDE - 1 + (y & 1) * 2) % SIDE) * SIDE;
        for x in 0..SIDE * 2 {
            let col = x / 2;
            let a = src[row + col];
            dst[y * SIDE * 2 + x] = if linear {
                let next = (col + SIDE - 1 + (x & 1) * 2) % SIDE;
                let b = src[row + next];
                let c = src[adj + col];
                let d = src[adj + next];
                pair(a, b, c, d) | (pair(a >> 8, b >> 8, c >> 8, d >> 8) << 8)
            } else {
                a
            };
        }
    }
}
