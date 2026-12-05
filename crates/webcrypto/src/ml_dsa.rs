//! ML-DSA ([FIPS 204]) for WebCrypto, per
//! [Modern Algorithms in the Web Cryptography API][modern-algos].
//!
//! `aws-lc-rs` only supports signing and verifying with an empty context
//! string, so we store keys as `openssl-aws-lc` `EVP_PKEY`s and set the context
//! string on `EVP_PKEY_CTX` via `aws-lc-sys`.
//!
//! [FIPS 204]: https://csrc.nist.gov/pubs/fips/204/final
//! [modern-algos]: https://wicg.github.io/webcrypto-modern-algos/#mldsa

use std::ffi::c_int;

use aws_lc_rs::rand::SecureRandom as _;
use foreign_types::{
    ForeignType as _,
    ForeignTypeRef as _,
};
use indexmap::{
    indexset,
    IndexSet,
};
use openssl_aws_lc::{
    error::ErrorStack,
    md_ctx::MdCtx,
    pkey::{
        PKey,
        Private,
        Public,
    },
    pkey_ctx::PkeyCtxRef,
};
use serde::{
    Deserialize,
    Serialize,
};
use serde_bytes::ByteBuf;
use spki::der::{
    asn1::{
        BitStringRef,
        ContextSpecificRef,
        OctetStringRef,
    },
    AnyRef,
    Decode as _,
    Encode as _,
    Tag,
    TagMode,
    TagNumber,
    Tagged as _,
};
use strum::{
    Display,
    EnumString,
};

use super::{
    check_usages_subset,
    ensure,
    CryptoKey,
    CryptoKeyKind,
    CryptoKeyPair,
    CryptoRng,
    DOMExceptionName,
    Error,
    ImportKeyInput,
    JsonWebKey,
    KeyData,
    KeyFormat,
    KeyType,
    KeyUsage,
    Result,
    URL_SAFE_FORGIVING,
};

/// Seed length in bytes (`ξ` in FIPS 204 `ML-DSA.KeyGen_internal`).
const SEED_LEN: usize = 32;

/// Maximum context string length in bytes (FIPS 204).
const MAX_CONTEXT_LEN: usize = 255;

#[derive(Serialize, Copy, Clone, Eq, PartialEq, Debug, Display, EnumString)]
#[strum(ascii_case_insensitive)]
pub enum MlDsaAlgorithm {
    #[serde(rename = "ML-DSA-44")]
    #[strum(serialize = "ML-DSA-44")]
    MlDsa44,
    #[serde(rename = "ML-DSA-65")]
    #[strum(serialize = "ML-DSA-65")]
    MlDsa65,
    #[serde(rename = "ML-DSA-87")]
    #[strum(serialize = "ML-DSA-87")]
    MlDsa87,
}

impl MlDsaAlgorithm {
    fn nid(self) -> c_int {
        match self {
            MlDsaAlgorithm::MlDsa44 => aws_lc_sys::NID_MLDSA44,
            MlDsaAlgorithm::MlDsa65 => aws_lc_sys::NID_MLDSA65,
            MlDsaAlgorithm::MlDsa87 => aws_lc_sys::NID_MLDSA87,
        }
    }

    /// `id-ml-dsa-*` OIDs from [RFC 9881].
    ///
    /// [RFC 9881]: https://www.rfc-editor.org/rfc/rfc9881
    fn oid(self) -> const_oid::ObjectIdentifier {
        match self {
            MlDsaAlgorithm::MlDsa44 => {
                const { const_oid::ObjectIdentifier::new_unwrap("2.16.840.1.101.3.4.3.17") }
            },
            MlDsaAlgorithm::MlDsa65 => {
                const { const_oid::ObjectIdentifier::new_unwrap("2.16.840.1.101.3.4.3.18") }
            },
            MlDsaAlgorithm::MlDsa87 => {
                const { const_oid::ObjectIdentifier::new_unwrap("2.16.840.1.101.3.4.3.19") }
            },
        }
    }

    /// Encoded public key length in bytes (FIPS 204 Table 2).
    fn public_key_len(self) -> usize {
        match self {
            MlDsaAlgorithm::MlDsa44 => 1312,
            MlDsaAlgorithm::MlDsa65 => 1952,
            MlDsaAlgorithm::MlDsa87 => 2592,
        }
    }

    /// Encoded `expandedKey` length in bytes (FIPS 204 Table 2, RFC 9881).
    fn expanded_key_len(self) -> usize {
        match self {
            MlDsaAlgorithm::MlDsa44 => 2560,
            MlDsaAlgorithm::MlDsa65 => 4032,
            MlDsaAlgorithm::MlDsa87 => 4896,
        }
    }
}

#[derive(Serialize)]
pub struct MlDsaKeyAlgorithm {
    pub name: MlDsaAlgorithm,
}

/// `ContextParams` dictionary passed to `sign` and `verify`.
#[derive(Deserialize, Default)]
pub struct ContextParams {
    /// Optional domain-separation context string (defaults to empty).
    pub context: Option<ByteBuf>,
}

impl ContextParams {
    fn context(&self) -> Result<&[u8]> {
        let context = self.context.as_deref().map_or(&[][..], Vec::as_slice);
        ensure!(
            context.len() <= MAX_CONTEXT_LEN,
            Error::dom(
                format!("ML-DSA context must be at most {MAX_CONTEXT_LEN} bytes"),
                DOMExceptionName::OperationError
            )
        );
        Ok(context)
    }
}

pub struct MlDsaPrivateKey {
    /// 32-byte seed (`ξ`), exported directly by `raw-seed`, `pkcs8`, and `jwk`.
    seed: [u8; SEED_LEN],
    pkey: PKey<Private>,
}

pub struct MlDsaPublicKey {
    pkey: PKey<Public>,
}

fn data_error(message: &'static str) -> Error {
    Error::dom(message, DOMExceptionName::DataError)
}

impl MlDsaPrivateKey {
    /// Expands `seed` via FIPS 204 `ML-DSA.KeyGen_internal`.
    fn from_seed(algorithm: MlDsaAlgorithm, seed: [u8; SEED_LEN]) -> Result<Self> {
        // SAFETY: `seed` contains `seed.len()` valid bytes, which AWS-LC
        // copies.
        let pkey = unsafe {
            aws_lc_sys::EVP_PKEY_pqdsa_new_raw_private_key(
                algorithm.nid(),
                seed.as_ptr(),
                seed.len(),
            )
        };
        if pkey.is_null() {
            return Err(ErrorStack::get().into());
        }
        // SAFETY: `pkey` is non-null and owned by us.
        let pkey = unsafe { PKey::from_ptr(pkey) };
        Ok(Self { seed, pkey })
    }

    fn public_key(&self, algorithm: MlDsaAlgorithm) -> Result<MlDsaPublicKey> {
        MlDsaPublicKey::from_bytes(algorithm, &self.pkey.raw_public_key()?)
    }

    /// Signs using FIPS 204's default hedged mode, which requires fresh
    /// randomness on every call.
    pub fn sign(
        &self,
        params: ContextParams,
        // AWS-LC internally uses system randomness
        _rng: &CryptoRng,
        data: &[u8],
    ) -> Result<Vec<u8>> {
        let context = params.context()?;
        let mut ctx = MdCtx::new()?;
        set_context(ctx.digest_sign_init(None, &self.pkey)?, context)?;
        let mut signature = Vec::new();
        ctx.digest_sign_to_vec(data, &mut signature)?;
        Ok(signature)
    }

    pub fn export_key(&self, algorithm: &MlDsaKeyAlgorithm, format: KeyFormat) -> Result<KeyData> {
        match format {
            KeyFormat::Pkcs8 => Ok(KeyData::Raw(
                pkcs8::PrivateKeyInfo {
                    algorithm: spki::AlgorithmIdentifier {
                        oid: algorithm.name.oid(),
                        parameters: None,
                    },
                    // RFC 9881 `ML-DSA-*-PrivateKey`
                    // `seed [0] IMPLICIT OCTET STRING` choice (the only variant
                    // WebCrypto exports).
                    private_key: &ContextSpecificRef {
                        tag_number: TagNumber::N0,
                        tag_mode: TagMode::Implicit,
                        value: &OctetStringRef::new(&self.seed)?,
                    }
                    .to_der()?,
                    public_key: None,
                }
                .to_der()?,
            )),
            KeyFormat::RawSeed => Ok(KeyData::Raw(self.seed.to_vec())),
            KeyFormat::Jwk => Ok(KeyData::Jwk(JsonWebKey {
                kty: Some("AKP".to_owned()),
                alg: Some(algorithm.name.to_string()),
                r#pub: Some(base64::encode_config(
                    self.pkey.raw_public_key()?,
                    base64::URL_SAFE_NO_PAD,
                )),
                r#priv: Some(base64::encode_config(self.seed, base64::URL_SAFE_NO_PAD)),
                ..Default::default()
            })),
            KeyFormat::Spki | KeyFormat::RawPublic => Err(Error::dom(
                "invalid export format for ML-DSA private key",
                DOMExceptionName::InvalidAccessError,
            )),
            KeyFormat::Raw => Err(unsupported_format()),
        }
    }
}

impl MlDsaPublicKey {
    fn from_bytes(algorithm: MlDsaAlgorithm, bytes: &[u8]) -> Result<Self> {
        ensure!(
            bytes.len() == algorithm.public_key_len(),
            data_error("ML-DSA public key has the wrong length")
        );
        // SAFETY: `bytes` points to `bytes.len()` valid bytes, which AWS-LC
        // copies.
        let pkey = unsafe {
            aws_lc_sys::EVP_PKEY_pqdsa_new_raw_public_key(
                algorithm.nid(),
                bytes.as_ptr(),
                bytes.len(),
            )
        };
        if pkey.is_null() {
            return Err(ErrorStack::get().into());
        }
        // SAFETY: `pkey` is non-null and owned by us.
        let pkey = unsafe { PKey::from_ptr(pkey) };
        Ok(Self { pkey })
    }

    pub fn verify(&self, params: ContextParams, data: &[u8], signature: &[u8]) -> Result<bool> {
        let context = params.context()?;
        let mut ctx = MdCtx::new()?;
        set_context(ctx.digest_verify_init(None, &self.pkey)?, context)?;
        // AWS-LC returns an error (rather than `Ok(false)`) when verification
        // fails, including for a wrong-length signature.
        Ok(ctx.digest_verify(data, signature).unwrap_or(false))
    }

    pub fn export_key(&self, algorithm: &MlDsaKeyAlgorithm, format: KeyFormat) -> Result<KeyData> {
        match format {
            KeyFormat::Spki => Ok(KeyData::Raw(
                spki::SubjectPublicKeyInfo {
                    algorithm: spki::AlgorithmIdentifierOwned {
                        oid: algorithm.name.oid(),
                        parameters: None,
                    },
                    subject_public_key: BitStringRef::from_bytes(&self.pkey.raw_public_key()?)?,
                }
                .to_der()?,
            )),
            KeyFormat::RawPublic => Ok(KeyData::Raw(self.pkey.raw_public_key()?)),
            KeyFormat::Jwk => Ok(KeyData::Jwk(JsonWebKey {
                kty: Some("AKP".to_owned()),
                alg: Some(algorithm.name.to_string()),
                r#pub: Some(base64::encode_config(
                    self.pkey.raw_public_key()?,
                    base64::URL_SAFE_NO_PAD,
                )),
                ..Default::default()
            })),
            KeyFormat::Pkcs8 | KeyFormat::RawSeed => Err(Error::dom(
                "invalid export format for ML-DSA public key",
                DOMExceptionName::InvalidAccessError,
            )),
            KeyFormat::Raw => Err(unsupported_format()),
        }
    }
}

fn unsupported_format() -> Error {
    Error::dom(
        "ML-DSA keys do not support the \"raw\" format",
        DOMExceptionName::NotSupportedError,
    )
}

fn set_context<T>(ctx: &mut PkeyCtxRef<T>, context: &[u8]) -> Result<()> {
    // SAFETY: `ctx` is a valid `EVP_PKEY_CTX` and `context` points to
    // `context.len()` valid bytes, which AWS-LC copies.
    let set = unsafe {
        aws_lc_sys::EVP_PKEY_CTX_set1_signature_context_string(
            ctx.as_ptr(),
            context.as_ptr(),
            context.len(),
        )
    };
    if set != 1 {
        return Err(ErrorStack::get().into());
    }
    Ok(())
}

pub fn generate_keypair(
    algorithm: MlDsaAlgorithm,
    rng: &CryptoRng,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> Result<CryptoKeyPair> {
    check_usages_subset(&usages, &[KeyUsage::Sign, KeyUsage::Verify])?;
    let mut seed = [0; SEED_LEN];
    rng.aws_lc().fill(&mut seed)?;
    let private_key = MlDsaPrivateKey::from_seed(algorithm, seed)?;
    let public_key = private_key.public_key(algorithm)?;
    Ok(CryptoKeyPair {
        private_key: private_crypto_key(
            algorithm,
            private_key,
            extractable,
            usages
                .intersection(&indexset![KeyUsage::Sign])
                .copied()
                .collect(),
        ),
        public_key: public_crypto_key(
            algorithm,
            public_key,
            true, // N.B.: public key is always extractable
            usages
                .intersection(&indexset![KeyUsage::Verify])
                .copied()
                .collect(),
        ),
    })
}

fn private_crypto_key(
    algorithm: MlDsaAlgorithm,
    key: MlDsaPrivateKey,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> CryptoKey {
    CryptoKey {
        kind: CryptoKeyKind::MlDsaPrivate {
            algorithm: MlDsaKeyAlgorithm { name: algorithm },
            key,
        },
        r#type: KeyType::Private,
        extractable,
        usages,
    }
}

fn public_crypto_key(
    algorithm: MlDsaAlgorithm,
    key: MlDsaPublicKey,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> CryptoKey {
    CryptoKey {
        kind: CryptoKeyKind::MlDsaPublic {
            algorithm: MlDsaKeyAlgorithm { name: algorithm },
            key,
        },
        r#type: KeyType::Public,
        extractable,
        usages,
    }
}

fn to_seed(bytes: &[u8]) -> Result<[u8; SEED_LEN]> {
    <[u8; SEED_LEN]>::try_from(bytes).map_err(|_| data_error("ML-DSA seed must be 256 bits"))
}

/// Parses an RFC 9881 `ML-DSA-*-PrivateKey` from PKCS#8
/// `PrivateKeyInfo.privateKey`.
fn private_key_from_der(algorithm: MlDsaAlgorithm, der: &[u8]) -> Result<MlDsaPrivateKey> {
    let private_key =
        AnyRef::from_der(der).map_err(|_| data_error("invalid ML-DSA private key"))?;
    match private_key.tag() {
        Tag::ContextSpecific {
            constructed: false,
            number: TagNumber::N0,
        } => MlDsaPrivateKey::from_seed(algorithm, to_seed(private_key.value())?),
        Tag::OctetString => Err(Error::dom(
            "ML-DSA private keys in the expandedKey format are not supported",
            DOMExceptionName::NotSupportedError,
        )),
        Tag::Sequence => {
            let (seed_bytes, expanded_key) = private_key
                .sequence(|reader| {
                    Ok((
                        OctetStringRef::decode(reader)?,
                        OctetStringRef::decode(reader)?,
                    ))
                })
                .map_err(|_| data_error("invalid ML-DSA private key"))?;
            ensure!(
                expanded_key.as_bytes().len() == algorithm.expanded_key_len(),
                data_error("ML-DSA expandedKey has the wrong length")
            );
            let key = MlDsaPrivateKey::from_seed(algorithm, to_seed(seed_bytes.as_bytes())?)?;
            ensure!(
                key.pkey.raw_private_key()? == expanded_key.as_bytes(),
                data_error("ML-DSA seed does not match expandedKey")
            );
            Ok(key)
        },
        _ => Err(data_error("invalid ML-DSA private key")),
    }
}

pub fn import_key(
    format: ImportKeyInput,
    algorithm: MlDsaAlgorithm,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> Result<CryptoKey> {
    match format {
        ImportKeyInput::Spki(der) => {
            check_usages_subset(&usages, &[KeyUsage::Verify])?;
            let spki = spki::SubjectPublicKeyInfo::<AnyRef, BitStringRef<'_>>::from_der(&der)
                .map_err(|_| data_error("invalid SubjectPublicKeyInfo document"))?;
            ensure!(
                spki.algorithm.oid == algorithm.oid(),
                data_error(
                    "SubjectPublicKeyInfo algorithm does not match the ML-DSA parameter set"
                )
            );
            ensure!(
                spki.algorithm.parameters.is_none(),
                data_error("SubjectPublicKeyInfo parameters must not be present")
            );
            let bytes = spki
                .subject_public_key
                .as_bytes()
                .ok_or_else(|| data_error("SubjectPublicKeyInfo public key has unused bits"))?;
            let key = MlDsaPublicKey::from_bytes(algorithm, bytes)?;
            Ok(public_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::RawPublic(bytes) => {
            check_usages_subset(&usages, &[KeyUsage::Verify])?;
            let key = MlDsaPublicKey::from_bytes(algorithm, &bytes)?;
            Ok(public_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::Pkcs8(der) => {
            check_usages_subset(&usages, &[KeyUsage::Sign])?;
            let pki = pkcs8::PrivateKeyInfo::from_der(&der)
                .map_err(|_| data_error("invalid PrivateKeyInfo document"))?;
            ensure!(
                pki.algorithm.oid == algorithm.oid(),
                data_error("PrivateKeyInfo algorithm does not match the ML-DSA parameter set")
            );
            ensure!(
                pki.algorithm.parameters.is_none(),
                data_error("PrivateKeyInfo parameters must not be present")
            );
            let key = private_key_from_der(algorithm, pki.private_key)?;
            Ok(private_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::RawSeed(bytes) => {
            check_usages_subset(&usages, &[KeyUsage::Sign])?;
            let key = MlDsaPrivateKey::from_seed(algorithm, to_seed(&bytes)?)?;
            Ok(private_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::Jwk(jwk) => {
            if jwk.r#priv.is_some() {
                check_usages_subset(&usages, &[KeyUsage::Sign])?;
            } else {
                check_usages_subset(&usages, &[KeyUsage::Verify])?;
            }
            jwk.check_kty("AKP")?;
            let name = algorithm.to_string();
            ensure!(
                jwk.alg.as_ref() == Some(&name),
                Error::dom(
                    format!("JWK \"alg\" must be {name:?}"),
                    DOMExceptionName::DataError
                )
            );
            jwk.check_key_ops_and_use(&usages, "sig")?;
            jwk.check_ext(extractable)?;
            let public_bytes = jwk
                .r#pub
                .as_ref()
                .and_then(|k| base64::decode_config(k, URL_SAFE_FORGIVING).ok())
                .ok_or_else(|| data_error("invalid key `pub`"))?;
            match &jwk.r#priv {
                Some(priv_) => {
                    let seed = base64::decode_config(priv_, URL_SAFE_FORGIVING)
                        .ok()
                        .and_then(|seed| <[u8; SEED_LEN]>::try_from(seed).ok())
                        .ok_or_else(|| data_error("invalid key `priv`"))?;
                    let key = MlDsaPrivateKey::from_seed(algorithm, seed)?;
                    ensure!(
                        key.pkey.raw_public_key()? == public_bytes,
                        data_error("JWK `priv` and `pub` do not match")
                    );
                    Ok(private_crypto_key(algorithm, key, extractable, usages))
                },
                None => {
                    let key = MlDsaPublicKey::from_bytes(algorithm, &public_bytes)?;
                    Ok(public_crypto_key(algorithm, key, extractable, usages))
                },
            }
        },
        ImportKeyInput::Raw(_) => Err(unsupported_format()),
    }
}
