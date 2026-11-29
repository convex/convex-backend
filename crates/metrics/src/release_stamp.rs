//! Post-link release metadata patched into Linux binaries' `.convex_stamp`
//! section by `tools/buck2/stamp_release_binary.py`.
//!
//! Layout (`STAMP_LEN` bytes, shared with `stamp_release_binary.py`):
//! - `0..8`: `CVXSTAMP` magic
//! - `8`: format (`0` = unstamped, `1` = stamped)
//! - release version, git SHA, commit timestamp: each a 1-byte length + UTF-8
//! - zero padding to `STAMP_LEN`
//!
//! Unstamped, malformed, and non-Linux binaries return `None`.

use std::sync::LazyLock;

const STAMP_LEN: usize = 256;
const MAGIC: &[u8; 8] = b"CVXSTAMP";
const FORMAT_STAMPED: u8 = 1;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct ReleaseStamp {
    release_version: Option<String>,
    git_sha: Option<String>,
    commit_timestamp: Option<String>,
}

// UnsafeCell prevents LLVM from marking the static constant and folding the
// unstamped initializer.
#[cfg(target_os = "linux")]
#[repr(C, align(16))]
struct StampSection(std::cell::UnsafeCell<[u8; STAMP_LEN]>);

// SAFETY: nothing writes to the section at runtime.
#[cfg(target_os = "linux")]
unsafe impl Sync for StampSection {}

// `#[used]` emits SHF_GNU_RETAIN so `--gc-sections` keeps the section.
#[cfg(target_os = "linux")]
#[used]
#[unsafe(link_section = ".convex_stamp")]
static CONVEX_STAMP: StampSection = StampSection(std::cell::UnsafeCell::new({
    let mut bytes = [0; STAMP_LEN];
    let mut i = 0;
    while i < MAGIC.len() {
        bytes[i] = MAGIC[i];
        i += 1;
    }
    bytes
}));

static RELEASE_STAMP: LazyLock<Option<ReleaseStamp>> = LazyLock::new(|| parse(&section_bytes()?));

#[cfg(target_os = "linux")]
fn section_bytes() -> Option<[u8; STAMP_LEN]> {
    let ptr = std::hint::black_box(CONVEX_STAMP.0.get());
    // SAFETY: the pointer is to an initialized, aligned static that nothing
    // writes to at runtime.
    Some(unsafe { std::ptr::read_volatile(ptr) })
}

#[cfg(not(target_os = "linux"))]
fn section_bytes() -> Option<[u8; STAMP_LEN]> {
    None
}

pub fn stamped_release_version() -> Option<&'static str> {
    RELEASE_STAMP.as_ref()?.release_version.as_deref()
}

pub fn stamped_git_sha() -> Option<&'static str> {
    RELEASE_STAMP.as_ref()?.git_sha.as_deref()
}

pub fn stamped_commit_timestamp() -> Option<&'static str> {
    RELEASE_STAMP.as_ref()?.commit_timestamp.as_deref()
}

/// Returns `None` for an unpatched or malformed section.
fn parse(bytes: &[u8; STAMP_LEN]) -> Option<ReleaseStamp> {
    let (magic, rest) = bytes.split_first_chunk::<8>()?;
    if magic != MAGIC {
        return None;
    }
    let (&format, mut rest) = rest.split_first()?;
    if format != FORMAT_STAMPED {
        return None;
    }
    let mut field = || -> Option<Option<String>> {
        let (&len, tail) = rest.split_first()?;
        let (value, tail) = tail.split_at_checked(len as usize)?;
        rest = tail;
        let value = std::str::from_utf8(value).ok()?;
        Some((!value.is_empty()).then(|| value.to_owned()))
    };
    Some(ReleaseStamp {
        release_version: field()?,
        git_sha: field()?,
        commit_timestamp: field()?,
    })
}
