//! Decoding configuration files into Rust types
use std::{
    collections::HashMap,
    io::Read as _,
    marker::PhantomData,
    str::FromStr,
};

use anyhow::Context as _;
use flate2::read::GzDecoder;
use prost_reflect::{
    prost::Message,
    DynamicMessage,
    MessageDescriptor,
};

/// Trait representing the decoding of a config file's contents to a generic
/// output type.
pub trait ConfigDecoder: Clone {
    type Output: PartialEq + Clone + Send + Sync + 'static;
    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<Self::Output>;
}

/// Simple decoder for getting the value of the config file as a UTF-8 string.
#[derive(Copy, Clone)]
pub struct TextDecoder;

impl ConfigDecoder for TextDecoder {
    type Output = String;

    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<String> {
        Ok(String::from_utf8(contents)?)
    }
}

#[derive(Copy, Clone)]
pub struct FromStrDecoder<T> {
    trim: bool,
    _marker: PhantomData<fn() -> T>,
}

impl<T> FromStrDecoder<T> {
    pub fn new() -> Self {
        Self {
            trim: false,
            _marker: PhantomData,
        }
    }

    /// Trim leading/trailing whitespace from the file contents before parsing.
    /// Useful for files with a trailing newline.
    pub fn trimmed(mut self) -> Self {
        self.trim = true;
        self
    }
}

impl<T: FromStr + PartialEq + Clone + Send + Sync + 'static> ConfigDecoder for FromStrDecoder<T>
where
    anyhow::Error: From<T::Err>,
{
    type Output = T;

    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<T> {
        let s = String::from_utf8(contents)?;
        let slice = if self.trim { s.trim() } else { s.as_str() };
        Ok(slice.parse()?)
    }
}

#[derive(Copy, Clone)]
pub struct DelimitedKeyValueDecoder<K, V> {
    delimiter: char,
    _marker: PhantomData<(K, V)>,
}

impl<K: FromStr, V: FromStr> DelimitedKeyValueDecoder<K, V> {
    pub fn new(delimiter: char) -> Self {
        Self {
            delimiter,
            _marker: PhantomData,
        }
    }
}

impl<K, V> ConfigDecoder for DelimitedKeyValueDecoder<K, V>
where
    K: FromStr + Eq + std::hash::Hash + Clone + Send + Sync + 'static,
    V: FromStr + Eq + Clone + Send + Sync + 'static,
    <K as FromStr>::Err: std::error::Error + Send + Sync + 'static,
    <V as FromStr>::Err: std::error::Error + Send + Sync + 'static,
{
    type Output = HashMap<K, V>;

    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<Self::Output> {
        let contents = std::str::from_utf8(&contents)?;
        let mut map = HashMap::new();
        for (index, line) in contents.lines().enumerate() {
            let line_number = index + 1;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let (key, value) = trimmed.split_once(self.delimiter).ok_or_else(|| {
                anyhow::anyhow!(
                    "failed to find delimiter `{}` in line: `{}`",
                    self.delimiter,
                    line
                )
            })?;
            // A bare `FromStr` error (for example strum's "Matching variant not found")
            // doesn't say which entry failed, so name the line and key. The value is
            // left out because `database_credentials` decodes URLs that can hold
            // passwords with this decoder.
            let parsed_key = key
                .parse()
                .with_context(|| format!("invalid key on line {line_number}"))?;
            let parsed_value = value
                .parse()
                .with_context(|| format!("invalid value for key `{key}` on line {line_number}"))?;
            map.insert(parsed_key, parsed_value);
        }
        Ok(map)
    }
}

/// No-op decoder for getting the raw bytes of the config file.
#[derive(Copy, Clone)]
pub struct BytesDecoder;
impl ConfigDecoder for BytesDecoder {
    type Output = Vec<u8>;

    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<Self::Output> {
        Ok(contents)
    }
}

pub trait ProstMessage = Message + Clone + Default + PartialEq + 'static;

/// Decodes textproto format to a Prost message. You need the
/// [`MessageDescriptor`] for the proto you intend to decode; this can be
/// obtained from the `FILE_DESCRIPTOR_BYTES` constant in every generated
/// protobuf crate.
#[derive(Clone)]
pub struct TextProtoDecoder<T: ProstMessage> {
    descriptor: MessageDescriptor,
    _type: PhantomData<T>,
}

impl<T: ProstMessage> TextProtoDecoder<T> {
    pub const fn new(descriptor: MessageDescriptor) -> Self {
        Self {
            descriptor,
            _type: PhantomData,
        }
    }
}

impl<T: ProstMessage> ConfigDecoder for TextProtoDecoder<T> {
    type Output = T;

    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<T> {
        let contents = std::str::from_utf8(&contents)?;
        let message = DynamicMessage::parse_text_format(self.descriptor.clone(), contents)?;
        Ok(message.transcode_to()?)
    }
}

/// Decodes a base64-encoded binary Prost message: standard-alphabet base64 of
/// the message's wire-format bytes, with any surrounding whitespace trimmed.
/// Empty or all-whitespace input decodes to the message's default value.
#[derive(Clone)]
pub struct Base64ProtoDecoder<T> {
    _type: PhantomData<fn() -> T>,
}

impl<T> Base64ProtoDecoder<T> {
    pub const fn new() -> Self {
        Self { _type: PhantomData }
    }
}

impl<T> Default for Base64ProtoDecoder<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T: ProstMessage> ConfigDecoder for Base64ProtoDecoder<T> {
    type Output = T;

    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<T> {
        let bytes = base64::decode(contents.trim_ascii())?;
        Ok(T::decode(&bytes[..])?)
    }
}

/// Decompresses gzipped contents before passing them to the inner decoder.
/// Contents without the gzip magic bytes pass through unchanged.
#[derive(Clone)]
pub struct GzipDecoder<D> {
    inner: D,
}

impl<D> GzipDecoder<D> {
    pub const fn new(inner: D) -> Self {
        Self { inner }
    }
}

const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];

impl<D: ConfigDecoder> ConfigDecoder for GzipDecoder<D> {
    type Output = D::Output;

    fn decode(&self, contents: Vec<u8>) -> anyhow::Result<Self::Output> {
        if !contents.starts_with(&GZIP_MAGIC) {
            return self.inner.decode(contents);
        }
        let mut decompressed = Vec::new();
        GzDecoder::new(&contents[..]).read_to_end(&mut decompressed)?;
        self.inner.decode(decompressed)
    }
}
