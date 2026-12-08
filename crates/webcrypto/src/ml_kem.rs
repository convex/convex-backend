//! ML-KEM ([FIPS 203]) for WebCrypto, per
//! [Modern Algorithms in the Web Cryptography API][modern-algos].
//!
//! WebCrypto private keys are the 64-byte seeds, but `aws-lc-rs` only imports
//! decapsulation keys in FIPS 203's expanded encoding, so we expand seeds with
//! `aws-lc-sys` and hand the result to `aws-lc-rs`.
//!
//! [FIPS 203]: https://csrc.nist.gov/pubs/fips/203/final
//! [modern-algos]: https://wicg.github.io/webcrypto-modern-algos/#ml-kem

use std::ptr;

use aws_lc_rs::{
    kem,
    rand::SecureRandom as _,
};
use foreign_types::ForeignType as _;
use indexmap::IndexSet;
use openssl_aws_lc::{
    error::ErrorStack,
    pkey::{
        PKey,
        Private,
    },
    pkey_ctx::PkeyCtx,
};
use serde::Serialize;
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
    EncapsulatedBits,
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

/// Seed length in bytes: FIPS 203 `ML-KEM.KeyGen_internal`'s `d` followed by
/// `z`, 32 bytes each.
pub(crate) const SEED_LEN: usize = 64;

pub(crate) const ENCAPSULATION_USAGES: [KeyUsage; 2] =
    [KeyUsage::EncapsulateKey, KeyUsage::EncapsulateBits];
pub(crate) const DECAPSULATION_USAGES: [KeyUsage; 2] =
    [KeyUsage::DecapsulateKey, KeyUsage::DecapsulateBits];

#[derive(Serialize, Copy, Clone, Eq, PartialEq, Debug, Display, EnumString)]
#[strum(ascii_case_insensitive)]
pub enum MlKemAlgorithm {
    #[serde(rename = "ML-KEM-512")]
    #[strum(serialize = "ML-KEM-512")]
    MlKem512,
    #[serde(rename = "ML-KEM-768")]
    #[strum(serialize = "ML-KEM-768")]
    MlKem768,
    #[serde(rename = "ML-KEM-1024")]
    #[strum(serialize = "ML-KEM-1024")]
    MlKem1024,
}

impl MlKemAlgorithm {
    fn aws_lc(self) -> &'static kem::Algorithm<kem::AlgorithmId> {
        match self {
            MlKemAlgorithm::MlKem512 => &kem::ML_KEM_512,
            MlKemAlgorithm::MlKem768 => &kem::ML_KEM_768,
            MlKemAlgorithm::MlKem1024 => &kem::ML_KEM_1024,
        }
    }

    fn nid(self) -> std::ffi::c_int {
        match self {
            MlKemAlgorithm::MlKem512 => aws_lc_sys::NID_MLKEM512,
            MlKemAlgorithm::MlKem768 => aws_lc_sys::NID_MLKEM768,
            MlKemAlgorithm::MlKem1024 => aws_lc_sys::NID_MLKEM1024,
        }
    }

    /// Encoded encapsulation key (`ek`) size in bytes, from FIPS 203 Table 3.
    pub(crate) fn public_key_len(self) -> usize {
        match self {
            MlKemAlgorithm::MlKem512 => 800,
            MlKemAlgorithm::MlKem768 => 1184,
            MlKemAlgorithm::MlKem1024 => 1568,
        }
    }

    /// Ciphertext size in bytes, from FIPS 203 Table 3.
    pub(crate) fn ciphertext_len(self) -> usize {
        match self {
            MlKemAlgorithm::MlKem512 => 768,
            MlKemAlgorithm::MlKem768 => 1088,
            MlKemAlgorithm::MlKem1024 => 1568,
        }
    }

    /// `id-alg-ml-kem-*` OIDs from [RFC 9935].
    ///
    /// [RFC 9935]: https://www.rfc-editor.org/rfc/rfc9935
    fn oid(self) -> const_oid::ObjectIdentifier {
        match self {
            MlKemAlgorithm::MlKem512 => {
                const { const_oid::ObjectIdentifier::new_unwrap("2.16.840.1.101.3.4.4.1") }
            },
            MlKemAlgorithm::MlKem768 => {
                const { const_oid::ObjectIdentifier::new_unwrap("2.16.840.1.101.3.4.4.2") }
            },
            MlKemAlgorithm::MlKem1024 => {
                const { const_oid::ObjectIdentifier::new_unwrap("2.16.840.1.101.3.4.4.3") }
            },
        }
    }
}

#[derive(Serialize)]
pub struct MlKemKeyAlgorithm {
    pub name: MlKemAlgorithm,
}

pub struct MlKemPrivateKey {
    /// 64-byte seed (`d || z`), exported directly by `raw-seed`, `pkcs8`, and
    /// `jwk`.
    seed: [u8; SEED_LEN],
    key: kem::DecapsulationKey,
    /// Encoded encapsulation key (`ek`). We store this separately because
    /// `aws-lc-rs` can' recover it from a decapsulation key it imported.
    public_key: Vec<u8>,
    /// Encoded decapsulation key (`dk`), which a PKCS#8 `both` document carries
    /// next to the seed.
    expanded_key: Vec<u8>,
}

pub struct MlKemPublicKey {
    key: kem::EncapsulationKey,
}

fn data_error(message: &'static str) -> Error {
    Error::dom(message, DOMExceptionName::DataError)
}

impl MlKemPrivateKey {
    /// Expands `seed` via FIPS 203 `ML-KEM.KeyGen_internal`.
    pub(crate) fn from_seed(algorithm: MlKemAlgorithm, seed: [u8; SEED_LEN]) -> Result<Self> {
        // SAFETY: A null engine selects the built-in KEM implementation.
        let ctx =
            unsafe { aws_lc_sys::EVP_PKEY_CTX_new_id(aws_lc_sys::EVP_PKEY_KEM, ptr::null_mut()) };
        if ctx.is_null() {
            return Err(ErrorStack::get().into());
        }
        // SAFETY: `ctx` is non-null and owned by us.
        let ctx = unsafe { PkeyCtx::<()>::from_ptr(ctx) };
        let mut pkey = ptr::null_mut();
        let mut seed_len = seed.len();
        // SAFETY: `ctx` is a valid KEM `EVP_PKEY_CTX`, `seed` contains
        // `seed_len` valid bytes which AWS-LC copies, and AWS-LC allocates a new
        // `EVP_PKEY` because `pkey` is null.
        let generated = unsafe {
            aws_lc_sys::EVP_PKEY_CTX_kem_set_params(ctx.as_ptr(), algorithm.nid()) == 1
                && aws_lc_sys::EVP_PKEY_keygen_init(ctx.as_ptr()) == 1
                && aws_lc_sys::EVP_PKEY_keygen_deterministic(
                    ctx.as_ptr(),
                    &mut pkey,
                    seed.as_ptr(),
                    &mut seed_len,
                ) == 1
        };
        if !generated || pkey.is_null() {
            return Err(ErrorStack::get().into());
        }
        // SAFETY: `pkey` is non-null and owned by us.
        let pkey = unsafe { PKey::<Private>::from_ptr(pkey) };
        let expanded_key = pkey.raw_private_key()?;
        Ok(Self {
            seed,
            key: kem::DecapsulationKey::new(algorithm.aws_lc(), &expanded_key)
                .map_err(anyhow::Error::from)?,
            public_key: pkey.raw_public_key()?,
            expanded_key,
        })
    }

    fn public_key(&self, algorithm: MlKemAlgorithm) -> Result<MlKemPublicKey> {
        MlKemPublicKey::from_bytes(algorithm, &self.public_key)
    }

    /// Encoded encapsulation key (`ek`).
    pub(crate) fn public_key_bytes(&self) -> &[u8] {
        &self.public_key
    }

    /// FIPS 203 `ML-KEM.Decaps`.
    pub fn decapsulate(&self, ciphertext: &[u8]) -> Result<Vec<u8>> {
        let shared_key = self.key.decapsulate(ciphertext.into()).map_err(|_| {
            Error::dom(
                "ML-KEM ciphertext has the wrong length",
                DOMExceptionName::OperationError,
            )
        })?;
        Ok(shared_key.as_ref().to_vec())
    }

    pub fn export_key(&self, algorithm: &MlKemKeyAlgorithm, format: KeyFormat) -> Result<KeyData> {
        match format {
            KeyFormat::Pkcs8 => Ok(KeyData::Raw(
                pkcs8::PrivateKeyInfo {
                    algorithm: spki::AlgorithmIdentifier {
                        oid: algorithm.name.oid(),
                        parameters: None,
                    },
                    // RFC 9935 `ML-KEM-*-PrivateKey`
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
                    &self.public_key,
                    base64::URL_SAFE_NO_PAD,
                )),
                r#priv: Some(base64::encode_config(self.seed, base64::URL_SAFE_NO_PAD)),
                ..Default::default()
            })),
            KeyFormat::Spki | KeyFormat::RawPublic => Err(Error::dom(
                "invalid export format for ML-KEM private key",
                DOMExceptionName::InvalidAccessError,
            )),
            KeyFormat::Raw => Err(unsupported_format()),
        }
    }
}

impl MlKemPublicKey {
    pub(crate) fn from_bytes(algorithm: MlKemAlgorithm, bytes: &[u8]) -> Result<Self> {
        let key = kem::EncapsulationKey::new(algorithm.aws_lc(), bytes)
            .map_err(|_| data_error("ML-KEM public key has the wrong length"))?;
        Ok(Self { key })
    }

    fn to_bytes(&self) -> Result<Vec<u8>> {
        let bytes = self.key.key_bytes().map_err(anyhow::Error::from)?;
        Ok(bytes.as_ref().to_vec())
    }

    /// FIPS 203 `ML-KEM.Encaps`, which requires fresh randomness on every
    /// call.
    pub fn encapsulate(
        &self,
        // AWS-LC internally uses system randomness
        _rng: &CryptoRng,
    ) -> Result<EncapsulatedBits> {
        // WebCrypto specifies FIPS 203's encapsulation key check (section 7.2)
        // as a step of encapsulation, failing with an OperationError, and
        // AWS-LC runs it here. Import accepts any key of the right length.
        let (ciphertext, shared_key) = self.key.encapsulate().map_err(|_| {
            Error::dom(
                "ML-KEM encapsulation key is invalid",
                DOMExceptionName::OperationError,
            )
        })?;
        Ok(EncapsulatedBits {
            shared_key: shared_key.as_ref().to_vec(),
            ciphertext: ciphertext.as_ref().to_vec(),
        })
    }

    pub fn export_key(&self, algorithm: &MlKemKeyAlgorithm, format: KeyFormat) -> Result<KeyData> {
        match format {
            KeyFormat::Spki => Ok(KeyData::Raw(
                spki::SubjectPublicKeyInfo {
                    algorithm: spki::AlgorithmIdentifierOwned {
                        oid: algorithm.name.oid(),
                        parameters: None,
                    },
                    subject_public_key: BitStringRef::from_bytes(&self.to_bytes()?)?,
                }
                .to_der()?,
            )),
            KeyFormat::RawPublic => Ok(KeyData::Raw(self.to_bytes()?)),
            KeyFormat::Jwk => Ok(KeyData::Jwk(JsonWebKey {
                kty: Some("AKP".to_owned()),
                alg: Some(algorithm.name.to_string()),
                r#pub: Some(base64::encode_config(
                    self.to_bytes()?,
                    base64::URL_SAFE_NO_PAD,
                )),
                ..Default::default()
            })),
            KeyFormat::Pkcs8 | KeyFormat::RawSeed => Err(Error::dom(
                "invalid export format for ML-KEM public key",
                DOMExceptionName::InvalidAccessError,
            )),
            KeyFormat::Raw => Err(unsupported_format()),
        }
    }
}

fn unsupported_format() -> Error {
    Error::dom(
        "ML-KEM keys do not support the \"raw\" format",
        DOMExceptionName::NotSupportedError,
    )
}

pub fn generate_keypair(
    algorithm: MlKemAlgorithm,
    rng: &CryptoRng,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> Result<CryptoKeyPair> {
    check_usages_subset(
        &usages,
        &[ENCAPSULATION_USAGES, DECAPSULATION_USAGES].concat(),
    )?;
    let mut seed = [0; SEED_LEN];
    rng.aws_lc().fill(&mut seed)?;
    let private_key = MlKemPrivateKey::from_seed(algorithm, seed)?;
    let public_key = private_key.public_key(algorithm)?;
    Ok(CryptoKeyPair {
        private_key: private_crypto_key(
            algorithm,
            private_key,
            extractable,
            usages
                .intersection(&IndexSet::from(DECAPSULATION_USAGES))
                .copied()
                .collect(),
        ),
        public_key: public_crypto_key(
            algorithm,
            public_key,
            true, // N.B.: public key is always extractable
            usages
                .intersection(&IndexSet::from(ENCAPSULATION_USAGES))
                .copied()
                .collect(),
        ),
    })
}

fn private_crypto_key(
    algorithm: MlKemAlgorithm,
    key: MlKemPrivateKey,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> CryptoKey {
    CryptoKey {
        kind: CryptoKeyKind::MlKemPrivate {
            algorithm: MlKemKeyAlgorithm { name: algorithm },
            key,
        },
        r#type: KeyType::Private,
        extractable,
        usages,
    }
}

fn public_crypto_key(
    algorithm: MlKemAlgorithm,
    key: MlKemPublicKey,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> CryptoKey {
    CryptoKey {
        kind: CryptoKeyKind::MlKemPublic {
            algorithm: MlKemKeyAlgorithm { name: algorithm },
            key,
        },
        r#type: KeyType::Public,
        extractable,
        usages,
    }
}

fn to_seed(bytes: &[u8]) -> Result<[u8; SEED_LEN]> {
    <[u8; SEED_LEN]>::try_from(bytes).map_err(|_| data_error("ML-KEM seed must be 512 bits"))
}

/// Parses an RFC 9935 `ML-KEM-*-PrivateKey` from PKCS#8
/// `PrivateKeyInfo.privateKey`.
fn private_key_from_der(algorithm: MlKemAlgorithm, der: &[u8]) -> Result<MlKemPrivateKey> {
    let private_key =
        AnyRef::from_der(der).map_err(|_| data_error("invalid ML-KEM private key"))?;
    match private_key.tag() {
        Tag::ContextSpecific {
            constructed: false,
            number: TagNumber::N0,
        } => MlKemPrivateKey::from_seed(algorithm, to_seed(private_key.value())?),
        Tag::OctetString => Err(Error::dom(
            "ML-KEM private keys in the expandedKey format are not supported",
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
                .map_err(|_| data_error("invalid ML-KEM private key"))?;
            let key = MlKemPrivateKey::from_seed(algorithm, to_seed(seed_bytes.as_bytes())?)?;
            ensure!(
                key.expanded_key == expanded_key.as_bytes(),
                data_error("ML-KEM seed does not match expandedKey")
            );
            Ok(key)
        },
        _ => Err(data_error("invalid ML-KEM private key")),
    }
}

pub fn import_key(
    format: ImportKeyInput,
    algorithm: MlKemAlgorithm,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> Result<CryptoKey> {
    match format {
        ImportKeyInput::Spki(der) => {
            check_usages_subset(&usages, &ENCAPSULATION_USAGES)?;
            let spki = spki::SubjectPublicKeyInfo::<AnyRef, BitStringRef<'_>>::from_der(&der)
                .map_err(|_| data_error("invalid SubjectPublicKeyInfo document"))?;
            ensure!(
                spki.algorithm.oid == algorithm.oid(),
                data_error(
                    "SubjectPublicKeyInfo algorithm does not match the ML-KEM parameter set"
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
            let key = MlKemPublicKey::from_bytes(algorithm, bytes)?;
            Ok(public_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::RawPublic(bytes) => {
            check_usages_subset(&usages, &ENCAPSULATION_USAGES)?;
            let key = MlKemPublicKey::from_bytes(algorithm, &bytes)?;
            Ok(public_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::Pkcs8(der) => {
            check_usages_subset(&usages, &DECAPSULATION_USAGES)?;
            let pki = pkcs8::PrivateKeyInfo::from_der(&der)
                .map_err(|_| data_error("invalid PrivateKeyInfo document"))?;
            ensure!(
                pki.algorithm.oid == algorithm.oid(),
                data_error("PrivateKeyInfo algorithm does not match the ML-KEM parameter set")
            );
            ensure!(
                pki.algorithm.parameters.is_none(),
                data_error("PrivateKeyInfo parameters must not be present")
            );
            let key = private_key_from_der(algorithm, pki.private_key)?;
            Ok(private_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::RawSeed(bytes) => {
            check_usages_subset(&usages, &DECAPSULATION_USAGES)?;
            let key = MlKemPrivateKey::from_seed(algorithm, to_seed(&bytes)?)?;
            Ok(private_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::Jwk(jwk) => {
            if jwk.r#priv.is_some() {
                check_usages_subset(&usages, &DECAPSULATION_USAGES)?;
            } else {
                check_usages_subset(&usages, &ENCAPSULATION_USAGES)?;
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
            jwk.check_key_ops_and_use(&usages, "enc")?;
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
                    let key = MlKemPrivateKey::from_seed(algorithm, seed)?;
                    ensure!(
                        key.public_key == public_bytes,
                        data_error("JWK `priv` and `pub` do not match")
                    );
                    Ok(private_crypto_key(algorithm, key, extractable, usages))
                },
                None => {
                    let key = MlKemPublicKey::from_bytes(algorithm, &public_bytes)?;
                    Ok(public_crypto_key(algorithm, key, extractable, usages))
                },
            }
        },
        ImportKeyInput::Raw(_) => Err(unsupported_format()),
    }
}
