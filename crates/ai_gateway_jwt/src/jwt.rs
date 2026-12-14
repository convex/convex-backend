//! RS256 and ES256 signing, and RS256 verification. Callers supply
//! claim-validation policy.

use std::{
    collections::HashSet,
    sync::Arc,
    time::SystemTime,
};

use anyhow::{
    bail,
    ensure,
    Context,
};
use aws_lc_rs::{
    rand::SystemRandom,
    signature::{
        EcdsaKeyPair,
        KeyPair,
        ECDSA_P256_SHA256_FIXED_SIGNING,
    },
};
use biscuit::{
    jwa::{
        Algorithm,
        SignatureAlgorithm,
    },
    jwk::{
        AlgorithmParameters,
        EllipticCurve,
        EllipticCurveKeyParameters,
        JWKSet,
        KeyOperations,
        PublicKeyUse,
        JWK,
    },
    jws::{
        Header,
        RegisteredHeader,
    },
    ClaimsSet,
    Compact,
    Empty,
    ValidationOptions,
    JWT,
};
use chrono::{
    DateTime,
    Utc,
};
use rsa::{
    pkcs1v15::SigningKey,
    sha2::Sha256,
    signature::{
        SignatureEncoding,
        Signer,
    },
    BoxedUint,
    PrivateKey,
    PublicKey,
};
use serde::{
    de::DeserializeOwned,
    Serialize,
};

/// Limits decoding work on untrusted tokens before parsing.
pub const MAX_JWT_SIZE: usize = 8 * 1024;

const JWT_MEDIA_TYPE: &str = "JWT";
const MIN_RSA_KEY_BITS: u64 = 2048;
const MAX_KEY_ID_LENGTH: usize = 128;
pub(crate) const MAX_VERIFICATION_KEYS: usize = 16;

/// A credential; access its contents explicitly through `as_str` or
/// `into_string`.
pub struct Jwt(String);

impl Jwt {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn into_string(self) -> String {
        self.0
    }
}

#[derive(Debug, Eq, PartialEq, thiserror::Error)]
pub enum JwtError {
    #[error("could not sign JWT")]
    SigningFailed,
    #[error("JWT exceeds the maximum size")]
    TokenTooLarge,
    #[error("invalid JWT")]
    InvalidToken,
}

/// Reads a JWT's registered expiration without verifying its signature.
/// This is suitable for cache freshness only; authentication must use a
/// [`JwtVerifier`].
pub fn unverified_expiration(token: &str) -> Result<SystemTime, JwtError> {
    if token.len() > MAX_JWT_SIZE {
        return Err(JwtError::TokenTooLarge);
    }
    let token = JWT::<Empty, Empty>::new_encoded(token);
    token
        .unverified_header()
        .map_err(|_| JwtError::InvalidToken)?;
    token.signature().map_err(|_| JwtError::InvalidToken)?;
    let payload = token
        .unverified_payload()
        .map_err(|_| JwtError::InvalidToken)?;
    let expiration: DateTime<Utc> = payload
        .registered
        .expiry
        .ok_or(JwtError::InvalidToken)?
        .into();
    Ok(expiration.into())
}

/// Signs RS256. Owns private key material, which must be kept out of logs.
#[derive(Clone)]
pub struct Rs256JwtSigner {
    key_id: String,
    signing_key: Arc<SigningKey<Sha256>>,
}

impl PartialEq for Rs256JwtSigner {
    fn eq(&self, other: &Self) -> bool {
        // Matching modulus and exponent identify the same RSA key, so the public
        // half detects a rotated key. `SigningKey` has no comparison of its own.
        fn public_half(signing_key: &SigningKey<Sha256>) -> PublicKey {
            AsRef::<PrivateKey>::as_ref(signing_key).to_public_key()
        }
        self.key_id == other.key_id
            && public_half(&self.signing_key) == public_half(&other.signing_key)
    }
}

impl Rs256JwtSigner {
    /// Loads one RSA signing key from a private JWK.
    ///
    /// The JWK must declare `alg=RS256`, a purpose that permits signing, a
    /// bounded `kid`, and at least a 2048-bit modulus.
    pub fn new(private_jwk: JWK<Empty>) -> anyhow::Result<Self> {
        let key_id = signature_key_id(&private_jwk, SignatureAlgorithm::RS256, KeyOperations::Sign)
            .context("invalid JWT signing key")?
            .to_owned();
        let AlgorithmParameters::RSA(parameters) = private_jwk.algorithm else {
            bail!("invalid JWT signing key");
        };
        ensure!(
            parameters.n.bits() >= MIN_RSA_KEY_BITS && parameters.other_primes_info.is_none(),
            "invalid JWT signing key"
        );
        let (Some(d), Some(p), Some(q)) = (parameters.d, parameters.p, parameters.q) else {
            bail!("invalid JWT signing key");
        };
        let private_key = PrivateKey::from_components(
            BoxedUint::from_be_slice_vartime(&parameters.n.to_bytes_be()),
            BoxedUint::from_be_slice_vartime(&parameters.e.to_bytes_be()),
            BoxedUint::from_be_slice_vartime(&d.to_bytes_be()),
            vec![
                BoxedUint::from_be_slice_vartime(&p.to_bytes_be()),
                BoxedUint::from_be_slice_vartime(&q.to_bytes_be()),
            ],
        )
        .context("invalid JWT signing key")?;
        private_key.validate().context("invalid JWT signing key")?;
        Ok(Self {
            key_id,
            signing_key: Arc::new(SigningKey::new(private_key)),
        })
    }

    /// Signs a claim set the caller has already assembled.
    ///
    /// `DeserializeOwned` is required because Biscuit's compact representation
    /// is bidirectional, even though signing only writes.
    pub fn sign<C: Serialize + DeserializeOwned>(
        &self,
        claims: &ClaimsSet<C>,
    ) -> Result<Jwt, JwtError> {
        sign_compact(
            &self.key_id,
            SignatureAlgorithm::RS256,
            JWT_MEDIA_TYPE,
            claims,
            |input| {
                Ok(self
                    .signing_key
                    .try_sign(input)
                    .map_err(|_| JwtError::SigningFailed)?
                    .to_vec())
            },
        )
    }
}

/// Signs ES256. Owns private key material, which must be kept out of logs.
#[derive(Clone)]
pub struct Es256JwtSigner {
    key_id: String,
    key_pair: Arc<EcdsaKeyPair>,
}

impl PartialEq for Es256JwtSigner {
    fn eq(&self, other: &Self) -> bool {
        // `EcdsaKeyPair` has no comparison of its own; matching public keys
        // identify the same key.
        self.key_id == other.key_id
            && self.key_pair.public_key().as_ref() == other.key_pair.public_key().as_ref()
    }
}

impl Es256JwtSigner {
    /// Loads one P-256 signing key from a private JWK.
    ///
    /// The JWK must declare `alg=ES256`, a purpose that permits signing, and a
    /// bounded `kid`.
    pub fn new(private_jwk: JWK<Empty>) -> anyhow::Result<Self> {
        let key_id = signature_key_id(&private_jwk, SignatureAlgorithm::ES256, KeyOperations::Sign)
            .context("invalid JWT signing key")?
            .to_owned();
        let AlgorithmParameters::EllipticCurve(EllipticCurveKeyParameters {
            curve: EllipticCurve::P256,
            x,
            y,
            d: Some(d),
            ..
        }) = private_jwk.algorithm
        else {
            bail!("invalid JWT signing key");
        };
        // Uncompressed SEC1 point: 0x04 || x || y. Loading it alongside `d` checks
        // that the JWK's public and private halves belong to the same key.
        let public_key = [&[0x04], x.as_slice(), y.as_slice()].concat();
        let key_pair = EcdsaKeyPair::from_private_key_and_public_key(
            &ECDSA_P256_SHA256_FIXED_SIGNING,
            &d,
            &public_key,
        )
        .map_err(|_| anyhow::anyhow!("invalid JWT signing key"))?;
        Ok(Self {
            key_id,
            key_pair: Arc::new(key_pair),
        })
    }

    /// Signs a claim set the caller has already assembled.
    ///
    /// `DeserializeOwned` is required because Biscuit's compact representation
    /// is bidirectional, even though signing only writes.
    pub fn sign<C: Serialize + DeserializeOwned>(
        &self,
        claims: &ClaimsSet<C>,
    ) -> Result<Jwt, JwtError> {
        self.sign_with_type(JWT_MEDIA_TYPE, claims)
    }

    pub fn sign_with_type<C: Serialize + DeserializeOwned>(
        &self,
        media_type: &str,
        claims: &ClaimsSet<C>,
    ) -> Result<Jwt, JwtError> {
        sign_compact(
            &self.key_id,
            SignatureAlgorithm::ES256,
            media_type,
            claims,
            |input| {
                // `FIXED` signatures are the 64-byte `r || s` encoding JWS requires
                // (RFC 7518 §3.4), not ASN.1 DER.
                Ok(self
                    .key_pair
                    .sign(&SystemRandom::new(), input)
                    .map_err(|_| JwtError::SigningFailed)?
                    .as_ref()
                    .to_vec())
            },
        )
    }
}

fn sign_compact<C: Serialize + DeserializeOwned>(
    key_id: &str,
    algorithm: SignatureAlgorithm,
    media_type: &str,
    claims: &ClaimsSet<C>,
    sign: impl FnOnce(&[u8]) -> Result<Vec<u8>, JwtError>,
) -> Result<Jwt, JwtError> {
    let header = Header::from_registered_header(RegisteredHeader {
        algorithm,
        media_type: Some(media_type.to_owned()),
        key_id: Some(key_id.to_owned()),
        ..Default::default()
    });
    let mut compact = Compact::with_capacity(3);
    compact.push(&header).map_err(|_| JwtError::SigningFailed)?;
    compact.push(claims).map_err(|_| JwtError::SigningFailed)?;
    let signature = sign(compact.encode().as_bytes())?;
    compact
        .push(&signature)
        .map_err(|_| JwtError::SigningFailed)?;
    Ok(Jwt(compact.encode()))
}

/// Verifies untrusted tokens using public keys only.
///
/// Equality compares the public key sets, letting `ConfigLoader` skip
/// publishing reloads whose keys are unchanged.
#[derive(Clone, PartialEq)]
pub struct JwtVerifier {
    public_keys: JWKSet<Empty>,
}

impl JwtVerifier {
    /// Loads a bounded public-key set.
    ///
    /// Multiple unique key IDs allow a current and previous key to overlap
    /// during a deployment-driven rotation.
    pub fn new(public_keys: JWKSet<Empty>) -> anyhow::Result<Self> {
        ensure!(
            !public_keys.keys.is_empty(),
            "JWT verifier requires at least one verification key"
        );
        ensure!(
            public_keys.keys.len() <= MAX_VERIFICATION_KEYS,
            "JWT verifier received {} verification keys; maximum is {MAX_VERIFICATION_KEYS}",
            public_keys.keys.len()
        );
        let mut key_ids = HashSet::with_capacity(public_keys.keys.len());
        for key in &public_keys.keys {
            let key_id = validate_public_verification_key(key)?;
            ensure!(
                key_ids.insert(key_id),
                "duplicate JWT verification key ID: {key_id}"
            );
        }
        Ok(Self { public_keys })
    }

    /// Checks the signature and the supplied validation options, then hands the
    /// claims back for the caller to apply its own policy to.
    pub fn verify<C>(
        &self,
        token: &str,
        options: ValidationOptions,
    ) -> Result<ClaimsSet<C>, JwtError>
    where
        C: Serialize + DeserializeOwned,
    {
        if token.len() > MAX_JWT_SIZE {
            return Err(JwtError::TokenTooLarge);
        }
        let token = JWT::<C, Empty>::new_encoded(token);
        let decoded = token
            .decode_with_jwks(&self.public_keys, Some(SignatureAlgorithm::RS256))
            .map_err(|_| JwtError::InvalidToken)?;
        decoded
            .validate(options)
            .map_err(|_| JwtError::InvalidToken)?;
        let JWT::Decoded { payload, .. } = decoded else {
            return Err(JwtError::InvalidToken);
        };
        Ok(payload)
    }
}

fn signature_key_id(
    jwk: &JWK<Empty>,
    algorithm: SignatureAlgorithm,
    operation: KeyOperations,
) -> Option<&str> {
    // RFC 7517 §4.2-4.3 lets a JWK state its purpose with `use`, `key_ops`, or
    // both; each that's present must permit `operation`.
    let permits_operation = match (&jwk.common.public_key_use, &jwk.common.key_operations) {
        (None, None) => false,
        (key_use, key_ops) => {
            key_use
                .as_ref()
                .is_none_or(|key_use| *key_use == PublicKeyUse::Signature)
                && key_ops
                    .as_ref()
                    .is_none_or(|key_ops| key_ops.contains(&operation))
        },
    };
    if jwk.common.algorithm != Some(Algorithm::Signature(algorithm)) || !permits_operation {
        return None;
    }
    jwk.common
        .key_id
        .as_deref()
        .filter(|key_id| !key_id.is_empty() && key_id.len() <= MAX_KEY_ID_LENGTH)
}

fn validate_public_verification_key(key: &JWK<Empty>) -> anyhow::Result<&str> {
    let key_id = signature_key_id(key, SignatureAlgorithm::RS256, KeyOperations::Verify)
        .context("invalid JWT verification key")?;
    let AlgorithmParameters::RSA(parameters) = &key.algorithm else {
        bail!("invalid JWT verification key");
    };
    ensure!(
        parameters.n.bits() >= MIN_RSA_KEY_BITS
            && parameters.d.is_none()
            && parameters.p.is_none()
            && parameters.q.is_none()
            && parameters.dp.is_none()
            && parameters.dq.is_none()
            && parameters.qi.is_none()
            && parameters.other_primes_info.is_none(),
        "invalid JWT verification key"
    );
    PublicKey::new(
        BoxedUint::from_be_slice_vartime(&parameters.n.to_bytes_be()),
        BoxedUint::from_be_slice_vartime(&parameters.e.to_bytes_be()),
    )
    .context("invalid JWT verification key")?;
    Ok(key_id)
}
