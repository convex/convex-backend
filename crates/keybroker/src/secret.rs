use std::{
    fmt,
    str::FromStr,
};

use anyhow::Context;
use rand::Rng;

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
pub struct Secret {
    key: [u8; 32],
}

impl TryFrom<&str> for Secret {
    type Error = anyhow::Error;

    fn try_from(s: &str) -> anyhow::Result<Self> {
        // The message leaves out the value and the decoder's error, which quotes a
        // character of it, because errors end up in logs.
        let key = const_hex::decode(s)
            .ok()
            .and_then(|key| key.try_into().ok())
            .with_context(|| {
                let problem = if s.contains('|') {
                    "This value looks like an admin key, which is generated from the instance \
                     secret."
                        .to_string()
                } else if s.chars().all(|c| c.is_ascii_hexdigit()) {
                    format!("This value has {} characters.", s.len())
                } else {
                    "This value has other characters.".to_string()
                };
                format!(
                    "Invalid instance secret: it must be 64 hexadecimal characters, like the \
                     output of `openssl rand -hex 32`. {problem}"
                )
            })?;
        Ok(Self { key })
    }
}

impl From<[u8; 32]> for Secret {
    fn from(key: [u8; 32]) -> Self {
        Self { key }
    }
}

impl TryFrom<Vec<u8>> for Secret {
    type Error = anyhow::Error;

    fn try_from(v: Vec<u8>) -> anyhow::Result<Self> {
        let key: [u8; 32] = v
            .try_into()
            .map_err(|e: Vec<u8>| anyhow::anyhow!("Key was {} bytes, not 32", e.len()))?;
        Ok(Self { key })
    }
}

impl Secret {
    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.key
    }

    pub fn random() -> Self {
        Self {
            key: rand::rng().random(),
        }
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", const_hex::encode(self.key))
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Secret")
            .field("key", &const_hex::encode(self.key))
            .finish()
    }
}

impl FromStr for Secret {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::try_from(s)
    }
}

pub type DeploymentSecret = Secret;
