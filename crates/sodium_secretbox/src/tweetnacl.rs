//! Derived from the public domain [TweetNaCl](https://tweetnacl.cr.yp.to/).
//! Translated to Rust with [c2rust](https://c2rust.com/) with a sprinkle of
//! manual fixes.
#![allow(clippy::needless_range_loop)]

use subtle::ConstantTimeEq as _;

fn ld32(x: &[u8]) -> u32 {
    u32::from_le_bytes(x[..4].try_into().unwrap())
}
fn st32(x: &mut [u8], u: u32) {
    x[..4].copy_from_slice(&u.to_le_bytes())
}
fn crypto_verify_16(x: &[u8], y: &[u8]) -> i32 {
    // NOTE: using subtle's ct_eq instead of TweetNaCl's handrolled version
    // (that can be defeated by the optimizer)
    if x[..16].ct_eq(&y[..16]).into() {
        0
    } else {
        -1
    }
}
fn core(out: &mut [u8], in_0: &[u8], k: &[u8], c: &[u8], h: i32) {
    let mut w: [u32; 16] = [0_u32; 16];
    let mut x: [u32; 16] = [0_u32; 16];
    let mut t: [u32; 4] = [0_u32; 4];
    for i in 0..4_usize {
        x[5 * i] = ld32(&c[4 * i..]);
        x[1 + i] = ld32(&k[4 * i..]);
        x[6 + i] = ld32(&in_0[4 * i..]);
        x[11 + i] = ld32(&k[16..][4 * i..]);
    }
    let y: [u32; 16] = x;
    for _ in 0..20_usize {
        for j in 0..4_usize {
            for m in 0..4_usize {
                t[m] = x[(5 * j + 4 * m) % 16];
            }
            t[1] ^= t[0].wrapping_add(t[3]).rotate_left(7);
            t[2] ^= t[1].wrapping_add(t[0]).rotate_left(9);
            t[3] ^= t[2].wrapping_add(t[1]).rotate_left(13);
            t[0] ^= t[3].wrapping_add(t[2]).rotate_left(18);
            for m in 0..4_usize {
                w[4 * j + (j + m) % 4] = t[m];
            }
        }
        x = w;
    }
    if h != 0 {
        for i in 0..16_usize {
            x[i] = x[i].wrapping_add(y[i]);
        }
        for i in 0..4_usize {
            x[5 * i] = x[5 * i].wrapping_sub(ld32(&c[4 * i..]));
            x[6 + i] = x[6 + i].wrapping_sub(ld32(&in_0[4 * i..]));
        }
        for i in 0..4_usize {
            st32(&mut out[4 * i..], x[5 * i]);
            st32(&mut out[16..][4 * i..], x[6 + i]);
        }
    } else {
        for i in 0..16_usize {
            st32(&mut out[4 * i..], x[i].wrapping_add(y[i]));
        }
    }
}
fn crypto_core_salsa20(out: &mut [u8], in_0: &[u8], k: &[u8], c: &[u8]) -> i32 {
    core(out, in_0, k, c, 0_i32);
    0_i32
}
fn crypto_core_hsalsa20(out: &mut [u8], in_0: &[u8], k: &[u8], c: &[u8]) -> i32 {
    core(out, in_0, k, c, 1_i32);
    0_i32
}
static SIGMA: [u8; 16] = *b"expand 32-byte k";
fn crypto_stream_salsa20_xor(
    mut c: &mut [u8],
    mut m: Option<&[u8]>,
    mut b: usize,
    n: &[u8],
    k: &[u8],
) -> i32 {
    let mut z: [u8; 16] = [0_u8; 16];
    let mut x: [u8; 64] = [0_u8; 64];
    if b == 0 {
        return 0_i32;
    }
    z[..8].copy_from_slice(&n[..8]);
    while b >= 64_usize {
        crypto_core_salsa20(&mut x[..], &z[..], k, &SIGMA[..]);
        for i in 0..64_usize {
            c[i] = if let Some(m) = m { m[i] } else { 0_u8 } ^ x[i];
        }
        let mut u = 1_u32;
        for i in 8..16 {
            u = u.wrapping_add(z[i] as u32);
            z[i] = u as u8;
            u >>= 8_i32;
        }
        b -= 64_usize;
        c = &mut c[64..];
        if let Some(m) = &mut m {
            *m = &m[64..];
        }
    }
    if b != 0 {
        crypto_core_salsa20(&mut x[..], &z[..], k, &SIGMA[..]);
        for i in 0..b {
            c[i] = (if let Some(m) = m { m[i] } else { 0_u8 }) ^ x[i];
        }
    }
    0_i32
}
fn crypto_stream_salsa20(c: &mut [u8], d: usize, n: &[u8], k: &[u8]) -> i32 {
    crypto_stream_salsa20_xor(c, None, d, n, k)
}
fn crypto_stream_xsalsa20(c: &mut [u8], d: usize, n: &[u8], k: &[u8]) -> i32 {
    let mut s: [u8; 32] = [0_u8; 32];
    crypto_core_hsalsa20(&mut s[..], n, k, &SIGMA[..]);
    crypto_stream_salsa20(c, d, &n[16..], &s[..])
}
fn crypto_stream_xsalsa20_xor(c: &mut [u8], m: &[u8], d: usize, n: &[u8], k: &[u8]) -> i32 {
    let mut s: [u8; 32] = [0_u8; 32];
    crypto_core_hsalsa20(&mut s[..], n, k, &SIGMA[..]);
    crypto_stream_salsa20_xor(c, Some(m), d, &n[16..], &s[..])
}
fn add1305(h: &mut [u32], c: &[u32]) {
    let mut u: u32 = 0_u32;
    for j in 0..17_usize {
        u = u.wrapping_add(h[j].wrapping_add(c[j]));
        h[j] = u & 255_u32;
        u >>= 8_i32;
    }
}
static MINUSP: [u32; 17] = [
    5_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32, 0_u32,
    0_u32, 0_u32, 0_u32, 252_u32,
];
fn crypto_onetimeauth_poly1305(out: &mut [u8], mut m: &[u8], mut n: usize, k: &[u8]) -> i32 {
    let mut x: [u32; 17] = [0_u32; 17];
    let mut r: [u32; 17] = [0_u32; 17];
    let mut h: [u32; 17] = [0_u32; 17];
    let mut c: [u32; 17] = [0_u32; 17];
    for j in 0..16_usize {
        r[j] = k[j] as u32;
    }
    r[3] &= 15_u32;
    r[4] &= 252_u32;
    r[7] &= 15_u32;
    r[8] &= 252_u32;
    r[11] &= 15_u32;
    r[12] &= 252_u32;
    r[15] &= 15_u32;
    while n > 0_usize {
        c = [0_u32; 17];
        let mut j: usize = 0_usize;
        while j < 16_usize && j < n {
            c[j] = m[j] as u32;
            j += 1;
        }
        c[j] = 1_u32;
        m = &m[j..];
        n -= j;
        add1305(&mut h[..], &c[..]);
        for i in 0..17_usize {
            x[i] = 0_u32;
            for j in 0..17_usize {
                x[i] = x[i].wrapping_add(h[j].wrapping_mul(if j <= i {
                    r[i - j]
                } else {
                    320_u32.wrapping_mul(r[i + 17 - j])
                }));
            }
        }
        h = x;
        let mut u: u32 = 0_u32;
        for j in 0..16_usize {
            u = u.wrapping_add(h[j]);
            h[j] = u & 255_u32;
            u >>= 8_i32;
        }
        u = u.wrapping_add(h[16]);
        h[16] = u & 3_u32;
        u = (5_u32).wrapping_mul(u >> 2_i32);
        for j in 0..16_usize {
            u = u.wrapping_add(h[j]);
            h[j] = u & 255_u32;
            u >>= 8_i32;
        }
        u = u.wrapping_add(h[16]);
        h[16] = u;
    }
    let g: [u32; 17] = h;
    add1305(&mut h[..], &MINUSP[..]);
    let s: u32 = (h[16] >> 7_i32).wrapping_neg();
    for j in 0..17_usize {
        h[j] ^= s & (g[j] ^ h[j]);
    }
    for j in 0..16_usize {
        c[j] = k[j + 16] as u32;
    }
    c[16] = 0_u32;
    add1305(&mut h[..], &c[..]);
    for j in 0..16_usize {
        out[j] = h[j] as u8;
    }
    0_i32
}
fn crypto_onetimeauth_poly1305_verify(h: &[u8], m: &[u8], n: usize, k: &[u8]) -> i32 {
    let mut x: [u8; 16] = [0_u8; 16];
    crypto_onetimeauth_poly1305(&mut x[..], m, n, k);
    crypto_verify_16(h, &x[..])
}
pub fn crypto_secretbox_xsalsa20poly1305(
    c: &mut [u8],
    m: &[u8],
    d: usize,
    n: &[u8],
    k: &[u8],
) -> i32 {
    if d < 32_usize {
        return -1_i32;
    }
    crypto_stream_xsalsa20_xor(c, m, d, n, k);
    let (c0, c1): (&mut [u8], &mut [u8]) = c.split_at_mut(32);
    let mut tag: [u8; 16] = [0_u8; 16];
    crypto_onetimeauth_poly1305(&mut tag, c1, d - 32_usize, c0);
    c[..16].fill(0_u8);
    c[16..32].copy_from_slice(&tag);
    0_i32
}
pub fn crypto_secretbox_xsalsa20poly1305_open(
    m: &mut [u8],
    c: &[u8],
    d: usize,
    n: &[u8],
    k: &[u8],
) -> i32 {
    let mut x: [u8; 32] = [0_u8; 32];
    if d < 32_usize {
        return -1_i32;
    }
    crypto_stream_xsalsa20(&mut x[..], 32_usize, n, k);
    if crypto_onetimeauth_poly1305_verify(&c[16..32], &c[32..], d - 32_usize, &x[..]) != 0_i32 {
        return -1_i32;
    }
    crypto_stream_xsalsa20_xor(m, c, d, n, k);
    m[..32].fill(0_u8);
    0_i32
}
