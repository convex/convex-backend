//! NaCl's (and libsodium's) secretbox_xsalsa20poly1305 construction, derived
//! from TweetNaCl. This is not fast, but it is compatible, safe, pure Rust, and
//! relatively light on dependencies.
#![forbid(unsafe_code)]

mod tweetnacl;

pub const KEYBYTES: usize = 32;
#[derive(Clone)]
pub struct Key([u8; KEYBYTES]);
impl Key {
    pub fn from_slice(bytes: &[u8]) -> Option<Self> {
        Some(Key(bytes.try_into().ok()?))
    }
}

pub const NONCEBYTES: usize = 24;
pub struct Nonce(pub [u8; NONCEBYTES]);
impl Nonce {
    pub fn from_slice(bytes: &[u8]) -> Option<Self> {
        Some(Nonce(bytes.try_into().ok()?))
    }
}

const MACBYTES: usize = 16;

/// Panics if OS entropy is not available.
pub fn gen_nonce() -> Nonce {
    let mut nonce = Nonce([0; NONCEBYTES]);
    getrandom::fill(&mut nonce.0).expect("Failed to generate nonce");
    nonce
}

pub fn seal(plaintext: &[u8], nonce: &Nonce, secret: &Key) -> Vec<u8> {
    let mut ciphertext = vec![0; plaintext.len() + 32];
    // annoying: tweetnacl's interface works on buffers with 32 extra bytes
    // prepended
    let mut long_plaintext = vec![0; 32];
    long_plaintext.extend_from_slice(plaintext);
    assert_eq!(
        tweetnacl::crypto_secretbox_xsalsa20poly1305(
            &mut ciphertext,
            &long_plaintext,
            long_plaintext.len(),
            &nonce.0,
            &secret.0,
        ),
        0,
        "crypto_secretbox_xsalsa20poly1305 failed"
    );
    ciphertext.drain(..16);
    ciphertext
}

/// Indicates that decryption failed for an unspecified reason.
#[derive(Debug)]
pub struct OpenError;
pub fn open(ciphertext: &[u8], nonce: &Nonce, secret: &Key) -> Result<Vec<u8>, OpenError> {
    let mut plaintext = vec![0; ciphertext.len().checked_sub(MACBYTES).ok_or(OpenError)? + 32];
    // annoying: tweetnacl's interface works on buffers with 32 extra bytes
    // prepended
    let mut long_ciphertext = vec![0; 16];
    long_ciphertext.extend_from_slice(ciphertext);
    if tweetnacl::crypto_secretbox_xsalsa20poly1305_open(
        &mut plaintext,
        &long_ciphertext,
        long_ciphertext.len(),
        &nonce.0,
        &secret.0,
    ) != 0
    {
        return Err(OpenError);
    }
    plaintext.drain(..32);
    Ok(plaintext)
}
