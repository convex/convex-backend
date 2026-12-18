//! Hybrid post-quantum/traditional KEMs for WebCrypto, per
//! [Modern Algorithms in the Web Cryptography API][modern-algos].
//!
//! Each algorithm pairs ML-KEM with an elliptic curve group in the CG framework
//! of [draft-irtf-cfrg-hybrid-kems-12][hybrid-kems], using the groups, labels,
//! and hash functions of
//! [draft-irtf-cfrg-concrete-hybrid-kems-04][concrete-hybrid-kems].
//! `MLKEM768-X25519` is X-Wing.
//!
//! [modern-algos]: https://wicg.github.io/webcrypto-modern-algos/#hybrid-kems
//! [hybrid-kems]: https://www.ietf.org/archive/id/draft-irtf-cfrg-hybrid-kems-12.html
//! [concrete-hybrid-kems]: https://www.ietf.org/archive/id/draft-irtf-cfrg-concrete-hybrid-kems-04.html

use aws_lc_rs::rand::SecureRandom as _;
use indexmap::IndexSet;
use openssl_aws_lc::{
    bn::{
        BigNum,
        BigNumContext,
    },
    derive::Deriver,
    ec::{
        EcGroup,
        EcKey,
        EcPoint,
        PointConversionForm,
    },
    hash::{
        hash_xof,
        Hasher,
        MessageDigest,
    },
    nid::Nid,
    pkey::{
        PKey,
        Private,
    },
};
use serde::Serialize;
use strum::{
    Display,
    EnumString,
};

use super::{
    check_usages_subset,
    ensure,
    ml_kem::{
        self,
        MlKemAlgorithm,
        MlKemPrivateKey,
        MlKemPublicKey,
        DECAPSULATION_USAGES,
        ENCAPSULATION_USAGES,
    },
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

/// `Nseed`
const SEED_LEN: usize = 32;

const X25519_LEN: usize = 32;

#[derive(Serialize, Copy, Clone, Eq, PartialEq, Debug, Display, EnumString)]
#[strum(ascii_case_insensitive)]
pub enum HybridKemAlgorithm {
    #[serde(rename = "MLKEM768-P256")]
    #[strum(serialize = "MLKEM768-P256")]
    MlKem768P256,
    #[serde(rename = "MLKEM768-X25519")]
    #[strum(serialize = "MLKEM768-X25519")]
    MlKem768X25519,
    #[serde(rename = "MLKEM1024-P384")]
    #[strum(serialize = "MLKEM1024-P384")]
    MlKem1024P384,
}

impl HybridKemAlgorithm {
    /// `KEM_PQ`.
    fn ml_kem(self) -> MlKemAlgorithm {
        match self {
            HybridKemAlgorithm::MlKem768P256 | HybridKemAlgorithm::MlKem768X25519 => {
                MlKemAlgorithm::MlKem768
            },
            HybridKemAlgorithm::MlKem1024P384 => MlKemAlgorithm::MlKem1024,
        }
    }

    /// `Group_T`.
    fn group(self) -> Group {
        match self {
            HybridKemAlgorithm::MlKem768P256 => Group::P256,
            HybridKemAlgorithm::MlKem768X25519 => Group::X25519,
            HybridKemAlgorithm::MlKem1024P384 => Group::P384,
        }
    }

    /// `Label`, which separates the algorithms' shared secrets.
    fn label(self) -> &'static [u8] {
        match self {
            HybridKemAlgorithm::MlKem768P256 => b"MLKEM768-P256",
            HybridKemAlgorithm::MlKem768X25519 => br"\.//^\",
            HybridKemAlgorithm::MlKem1024P384 => b"MLKEM1024-P384",
        }
    }

    /// `C2PRICombiner` with SHA3-256 as the KDF.
    fn combine(self, ss_pq: &[u8], ss_t: &[u8], ct_t: &[u8], ek_t: &[u8]) -> Result<Vec<u8>> {
        let mut hasher = Hasher::new(MessageDigest::sha3_256())?;
        for input in [ss_pq, ss_t, ct_t, ek_t, self.label()] {
            hasher.update(input)?;
        }
        Ok(hasher.finish()?.to_vec())
    }
}

/// A nominal group from section 3.1 of the concrete hybrid KEMs draft.
#[derive(Copy, Clone)]
enum Group {
    P256,
    P384,
    X25519,
}

impl Group {
    /// `Nseed`, the bytes of seed that `RandomScalar` takes. P-256's covers
    /// four candidate scalars, since one is out of range with probability
    /// 2^-32.
    fn seed_len(self) -> usize {
        match self {
            Group::P256 => 128,
            Group::P384 => 48,
            Group::X25519 => X25519_LEN,
        }
    }

    /// `Nelem`, the size in bytes of an encoded group element.
    fn element_len(self) -> usize {
        match self {
            Group::P256 => 65,
            Group::P384 => 97,
            Group::X25519 => X25519_LEN,
        }
    }

    /// `RandomScalar`.
    fn random_scalar(self, seed: &[u8]) -> Result<Scalar> {
        match self {
            Group::P256 => nist_scalar(Nid::X9_62_PRIME256V1, 32, seed),
            Group::P384 => nist_scalar(Nid::SECP384R1, 48, seed),
            Group::X25519 => Ok(Scalar::X25519(seed.try_into()?)),
        }
    }
}

/// `RandomScalar` for P-256 and P-384: the first `scalar_len`-byte chunk of
/// `seed` that is a big-endian integer in `[1, order)`.
fn nist_scalar(curve: Nid, scalar_len: usize, seed: &[u8]) -> Result<Scalar> {
    let group = EcGroup::from_curve_name(curve)?;
    let mut ctx = BigNumContext::new()?;
    let mut order = BigNum::new()?;
    group.order(&mut order, &mut ctx)?;
    for candidate in seed.chunks_exact(scalar_len) {
        let scalar = BigNum::from_slice(candidate)?;
        if scalar.num_bits() == 0 || scalar >= order {
            continue;
        }
        let mut public_key = EcPoint::new(&group)?;
        public_key.mul_generator2(&group, &scalar, &mut ctx)?;
        return Ok(Scalar::Nist(EcKey::from_private_components(
            &group,
            &scalar,
            &public_key,
        )?));
    }
    Err(Error::dom(
        "seed does not contain an elliptic curve private key",
        DOMExceptionName::OperationError,
    ))
}

/// A scalar of a [`Group`], which is a Diffie-Hellman private key.
enum Scalar {
    Nist(EcKey<Private>),
    X25519([u8; X25519_LEN]),
}

impl Scalar {
    /// `Exp(g, self)`: the encoded Diffie-Hellman public key.
    fn public_element(&self) -> Result<Vec<u8>> {
        match self {
            Scalar::Nist(key) => {
                let mut ctx = BigNumContext::new()?;
                Ok(key.public_key().to_bytes(
                    key.group(),
                    PointConversionForm::UNCOMPRESSED,
                    &mut ctx,
                )?)
            },
            Scalar::X25519(scalar) => {
                let mut element = [0; X25519_LEN];
                // SAFETY: Both pointers are to 32-byte arrays.
                unsafe {
                    aws_lc_sys::X25519_public_from_private(element.as_mut_ptr(), scalar.as_ptr())
                };
                Ok(element.to_vec())
            },
        }
    }

    /// `ElementToSharedSecret(Exp(element, self))`: the Diffie-Hellman shared
    /// secret. `element` is the peer's public key, which must have length
    /// `Nelem`. Fails if `element` does not encode a group element. For
    /// X25519, the failing elements are the low-order points, whose shared
    /// secret is all zero.
    fn shared_secret(&self, element: &[u8]) -> Result<Vec<u8>> {
        match self {
            Scalar::Nist(key) => {
                let invalid = || {
                    Error::dom(
                        "invalid elliptic curve point",
                        DOMExceptionName::OperationError,
                    )
                };
                // Elements are in SEC 1's uncompressed encoding. AWS-LC also
                // allows the hybrid encoding, which has the same length.
                ensure!(element.first() == Some(&0x04), invalid());
                let mut ctx = BigNumContext::new()?;
                let point =
                    EcPoint::from_bytes(key.group(), element, &mut ctx).map_err(|_| invalid())?;
                let peer = PKey::from_ec_key(EcKey::from_public_key(key.group(), &point)?)?;
                let private_key = PKey::from_ec_key(key.clone())?;
                let mut deriver = Deriver::new(&private_key)?;
                deriver.set_peer(&peer)?;
                Ok(deriver.derive_to_vec()?)
            },
            Scalar::X25519(scalar) => {
                let mut shared_secret = [0; X25519_LEN];
                // SAFETY: All three pointers are to 32-byte arrays.
                let nonzero = unsafe {
                    aws_lc_sys::X25519(
                        shared_secret.as_mut_ptr(),
                        scalar.as_ptr(),
                        <&[u8; X25519_LEN]>::try_from(element)?.as_ptr(),
                    )
                };
                // `X25519` returns 0 exactly when the shared secret is all
                // zero, which it checks in constant time. RFC 7748 Section 6.1
                // permits aborting here, and the CG framework lets `Exp` fail
                // on an invalid element. Node and Chrome both fail, so a
                // ciphertext or encapsulation key they reject fails here too.
                ensure!(
                    nonzero == 1,
                    Error::dom(
                        "X25519 element is a low-order point",
                        DOMExceptionName::OperationError,
                    )
                );
                Ok(shared_secret.to_vec())
            },
        }
    }
}

#[derive(Serialize)]
pub struct HybridKemKeyAlgorithm {
    pub name: HybridKemAlgorithm,
}

pub struct HybridKemPrivateKey {
    algorithm: HybridKemAlgorithm,
    /// The decapsulation key, exported directly by `raw-seed` and `jwk`.
    seed: [u8; SEED_LEN],
    /// `dk_PQ`.
    ml_kem: MlKemPrivateKey,
    /// `dk_T`.
    scalar: Scalar,
    /// The encoded encapsulation key: `ek_PQ` followed by `ek_T`.
    public_key: Vec<u8>,
}

pub struct HybridKemPublicKey {
    algorithm: HybridKemAlgorithm,
    /// `ek_PQ`.
    ml_kem: MlKemPublicKey,
    /// The encoded encapsulation key: `ek_PQ` followed by `ek_T`.
    bytes: Vec<u8>,
}

fn data_error(message: &'static str) -> Error {
    Error::dom(message, DOMExceptionName::DataError)
}

/// WebCrypto reports a failure of `GenerateKeyPair`, `DeriveKeyPair`,
/// `Encaps`, or `Decaps` as an `OperationError`, whichever of its steps
/// failed.
fn operation_error(error: Error) -> Error {
    match error {
        Error::Other(_) => Error::dom(
            "hybrid KEM operation failed",
            DOMExceptionName::OperationError,
        ),
        Error::Dom { .. } | Error::Type(_) | Error::NotImplemented { .. } => error,
    }
}

// TODO: wipe the secrets this module holds in Rust buffers when they are
// dropped: the expanded and ephemeral seeds, the component shared secrets,
// and the keys' seed and X25519 scalar. AWS-LC wipes its own allocations when
// it frees them.

impl HybridKemPrivateKey {
    fn from_seed(algorithm: HybridKemAlgorithm, seed: [u8; SEED_LEN]) -> Result<Self> {
        Self::derive_key_pair(algorithm, seed).map_err(operation_error)
    }

    /// `DeriveKeyPair`: expands `seed` with SHAKE256 into the seeds of the two
    /// component private keys (`expandDecapsKeyG`).
    fn derive_key_pair(algorithm: HybridKemAlgorithm, seed: [u8; SEED_LEN]) -> Result<Self> {
        let group = algorithm.group();
        let mut seed_full = vec![0; ml_kem::SEED_LEN + group.seed_len()];
        hash_xof(MessageDigest::shake_256(), &seed, &mut seed_full)?;
        let (seed_pq, seed_t) = seed_full.split_at(ml_kem::SEED_LEN);
        let ml_kem = MlKemPrivateKey::from_seed(algorithm.ml_kem(), seed_pq.try_into()?)?;
        let scalar = group.random_scalar(seed_t)?;
        let public_key = [ml_kem.public_key_bytes(), &scalar.public_element()?].concat();
        Ok(Self {
            algorithm,
            seed,
            ml_kem,
            scalar,
            public_key,
        })
    }

    fn public_key(&self) -> Result<HybridKemPublicKey> {
        HybridKemPublicKey::from_bytes(self.algorithm, &self.public_key)
    }

    pub fn decapsulate(&self, ciphertext: &[u8]) -> Result<Vec<u8>> {
        self.decaps(ciphertext).map_err(operation_error)
    }

    /// The CG framework's `Decaps`.
    fn decaps(&self, ciphertext: &[u8]) -> Result<Vec<u8>> {
        let algorithm = self.algorithm;
        let ml_kem_algorithm = algorithm.ml_kem();
        let ct_pq_len = ml_kem_algorithm.ciphertext_len();
        ensure!(
            ciphertext.len() == ct_pq_len + algorithm.group().element_len(),
            Error::dom(
                "hybrid KEM ciphertext has the wrong length",
                DOMExceptionName::OperationError,
            )
        );
        let (ct_pq, ct_t) = ciphertext.split_at(ct_pq_len);
        let ss_pq = self.ml_kem.decapsulate(ct_pq)?;
        let ss_t = self.scalar.shared_secret(ct_t)?;
        let ek_t = &self.public_key[ml_kem_algorithm.public_key_len()..];
        algorithm.combine(&ss_pq, &ss_t, ct_t, ek_t)
    }

    pub fn export_key(&self, format: KeyFormat) -> Result<KeyData> {
        match format {
            KeyFormat::RawSeed => Ok(KeyData::Raw(self.seed.to_vec())),
            KeyFormat::Jwk => Ok(KeyData::Jwk(JsonWebKey {
                kty: Some("AKP".to_owned()),
                alg: Some(self.algorithm.to_string()),
                r#pub: Some(base64::encode_config(
                    &self.public_key,
                    base64::URL_SAFE_NO_PAD,
                )),
                r#priv: Some(base64::encode_config(self.seed, base64::URL_SAFE_NO_PAD)),
                ..Default::default()
            })),
            KeyFormat::RawPublic => Err(Error::dom(
                "invalid export format for hybrid KEM private key",
                DOMExceptionName::InvalidAccessError,
            )),
            KeyFormat::Raw | KeyFormat::Pkcs8 | KeyFormat::Spki => Err(unsupported_format()),
        }
    }
}

impl HybridKemPublicKey {
    /// Accepts any key of the right length: WebCrypto leaves checking the two
    /// component keys to encapsulation.
    fn from_bytes(algorithm: HybridKemAlgorithm, bytes: &[u8]) -> Result<Self> {
        let ml_kem_algorithm = algorithm.ml_kem();
        let ek_pq_len = ml_kem_algorithm.public_key_len();
        ensure!(
            bytes.len() == ek_pq_len + algorithm.group().element_len(),
            data_error("hybrid KEM public key has the wrong length")
        );
        Ok(Self {
            algorithm,
            ml_kem: MlKemPublicKey::from_bytes(ml_kem_algorithm, &bytes[..ek_pq_len])?,
            bytes: bytes.to_vec(),
        })
    }

    pub fn encapsulate(&self, rng: &CryptoRng) -> Result<EncapsulatedBits> {
        self.encaps(rng).map_err(operation_error)
    }

    /// The CG framework's `Encaps`, which requires fresh randomness on every
    /// call.
    fn encaps(&self, rng: &CryptoRng) -> Result<EncapsulatedBits> {
        let algorithm = self.algorithm;
        let group = algorithm.group();
        let ek_t = &self.bytes[algorithm.ml_kem().public_key_len()..];
        let EncapsulatedBits {
            shared_key: ss_pq,
            mut ciphertext,
        } = self.ml_kem.encapsulate(rng)?;
        let mut ephemeral_seed = vec![0; group.seed_len()];
        rng.aws_lc().fill(&mut ephemeral_seed)?;
        let ephemeral = group.random_scalar(&ephemeral_seed)?;
        let ct_t = ephemeral.public_element()?;
        let ss_t = ephemeral.shared_secret(ek_t)?;
        let shared_key = algorithm.combine(&ss_pq, &ss_t, &ct_t, ek_t)?;
        ciphertext.extend_from_slice(&ct_t);
        Ok(EncapsulatedBits {
            shared_key,
            ciphertext,
        })
    }

    pub fn export_key(&self, format: KeyFormat) -> Result<KeyData> {
        match format {
            KeyFormat::RawPublic => Ok(KeyData::Raw(self.bytes.clone())),
            KeyFormat::Jwk => Ok(KeyData::Jwk(JsonWebKey {
                kty: Some("AKP".to_owned()),
                alg: Some(self.algorithm.to_string()),
                r#pub: Some(base64::encode_config(&self.bytes, base64::URL_SAFE_NO_PAD)),
                ..Default::default()
            })),
            KeyFormat::RawSeed => Err(Error::dom(
                "invalid export format for hybrid KEM public key",
                DOMExceptionName::InvalidAccessError,
            )),
            KeyFormat::Raw | KeyFormat::Pkcs8 | KeyFormat::Spki => Err(unsupported_format()),
        }
    }
}

fn unsupported_format() -> Error {
    Error::dom(
        "hybrid KEM keys only support the \"raw-public\", \"raw-seed\", and \"jwk\" formats",
        DOMExceptionName::NotSupportedError,
    )
}

pub fn generate_keypair(
    algorithm: HybridKemAlgorithm,
    rng: &CryptoRng,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> Result<CryptoKeyPair> {
    check_usages_subset(
        &usages,
        &[ENCAPSULATION_USAGES, DECAPSULATION_USAGES].concat(),
    )?;
    let mut seed = [0; SEED_LEN];
    rng.aws_lc()
        .fill(&mut seed)
        .map_err(|error| operation_error(error.into()))?;
    let private_key = HybridKemPrivateKey::from_seed(algorithm, seed)?;
    let public_key = private_key.public_key()?;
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
    algorithm: HybridKemAlgorithm,
    key: HybridKemPrivateKey,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> CryptoKey {
    CryptoKey {
        kind: CryptoKeyKind::HybridKemPrivate {
            algorithm: HybridKemKeyAlgorithm { name: algorithm },
            key,
        },
        r#type: KeyType::Private,
        extractable,
        usages,
    }
}

fn public_crypto_key(
    algorithm: HybridKemAlgorithm,
    key: HybridKemPublicKey,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> CryptoKey {
    CryptoKey {
        kind: CryptoKeyKind::HybridKemPublic {
            algorithm: HybridKemKeyAlgorithm { name: algorithm },
            key,
        },
        r#type: KeyType::Public,
        extractable,
        usages,
    }
}

pub fn import_key(
    format: ImportKeyInput,
    algorithm: HybridKemAlgorithm,
    extractable: bool,
    usages: IndexSet<KeyUsage>,
) -> Result<CryptoKey> {
    match format {
        ImportKeyInput::RawPublic(bytes) => {
            check_usages_subset(&usages, &ENCAPSULATION_USAGES)?;
            let key = HybridKemPublicKey::from_bytes(algorithm, &bytes)?;
            Ok(public_crypto_key(algorithm, key, extractable, usages))
        },
        ImportKeyInput::RawSeed(bytes) => {
            check_usages_subset(&usages, &DECAPSULATION_USAGES)?;
            let seed = <[u8; SEED_LEN]>::try_from(bytes)
                .map_err(|_| data_error("hybrid KEM seed must be 256 bits"))?;
            let key = HybridKemPrivateKey::from_seed(algorithm, seed)?;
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
                    let key = HybridKemPrivateKey::from_seed(algorithm, seed)?;
                    ensure!(
                        key.public_key == public_bytes,
                        data_error("JWK `priv` and `pub` do not match")
                    );
                    Ok(private_crypto_key(algorithm, key, extractable, usages))
                },
                None => {
                    let key = HybridKemPublicKey::from_bytes(algorithm, &public_bytes)?;
                    Ok(public_crypto_key(algorithm, key, extractable, usages))
                },
            }
        },
        ImportKeyInput::Raw(_) | ImportKeyInput::Pkcs8(_) | ImportKeyInput::Spki(_) => {
            Err(unsupported_format())
        },
    }
}
