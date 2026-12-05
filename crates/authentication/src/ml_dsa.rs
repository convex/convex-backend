//! ML-DSA signatures on `customJwt` tokens, as [RFC 9964] defines them for
//! JOSE: `alg` is `ML-DSA-44`, `ML-DSA-65` or `ML-DSA-87`, and the public key
//! is a JWK with `kty: "AKP"`.
//!
//! `biscuit`, which verifies the other `customJwt` algorithms, can represent
//! neither the key type nor the algorithm names, so these tokens are checked
//! here. The cryptography is [`webcrypto`]'s. This module only reads the
//! compact serialization and picks the key.
//!
//! [RFC 9964]: https://www.rfc-editor.org/rfc/rfc9964

use biscuit::{
    ClaimsSet,
    Compact,
    CompactPart,
};
use indexmap::IndexSet;
use serde_json::Value as JsonValue;
use webcrypto::{
    ml_dsa::{
        ContextParams,
        MlDsaAlgorithm,
    },
    ImportKeyAlgorithm,
    KeyData,
    KeyFormat,
    KeyUsage,
    SignVerifyAlgorithm,
};

/// The `kty` of an ML-DSA public key in a JWKS.
const AKP: &str = "AKP";

/// Why [`verify_compact`] refused a token.
#[derive(Debug, Eq, PartialEq, thiserror::Error)]
pub enum VerifyError {
    #[error("the token must have exactly three parts")]
    Parts,
    #[error("the token's {0} is not base64url without padding")]
    Encoding(&'static str),
    #[error("the token's header is not a JSON object")]
    Header,
    #[error("the token's 'alg' header is not '{expected}'")]
    Algorithm { expected: String },
    #[error("the token's header has a 'crit' member, which is not supported")]
    Critical,
    #[error("the token's header has no 'kid' (key ID)")]
    KidMissing,
    #[error("the JWKS is not a JSON object with a 'keys' array")]
    Jwks,
    #[error("no {algorithm} key in the provider's JWKS has the token's 'kid' (key ID)")]
    KeyNotFound { algorithm: String },
    #[error("more than one {algorithm} key in the provider's JWKS has the token's 'kid' (key ID)")]
    KeyAmbiguous { algorithm: String },
    #[error("the key's 'pub' is not a valid {algorithm} public key")]
    PublicKey { algorithm: String },
    #[error("the signature is invalid")]
    Signature,
}

/// Checks the signature of a compact JWS against the ML-DSA keys of a JWKS
/// and returns the payload bytes.
///
/// `algorithm` is the one the provider is configured with. The token's `alg`
/// header and the key's `alg` must both name it exactly, so neither the token
/// nor the JWKS can choose how the token is verified.
///
/// This checks nothing about the payload. Callers parse it with
/// [`claims_from_payload`] and validate the claims.
///
/// # The order of the checks
///
/// The checks that read the token alone come first: its three parts, their
/// encoding, and its header's shape, `crit` and `kid`. Only then is anything
/// compared with the provider, starting with `alg`. Where errors are redacted,
/// a client still sees the errors of the first group, so none of them may
/// depend on the provider. If `alg` were compared before `kid`, a token with
/// no `kid` would get one answer from a provider for the token's own `alg`
/// and another from every other provider, and three such tokens would show
/// which parameter set a provider uses.
pub fn verify_compact(
    token: &str,
    jwks: &[u8],
    algorithm: MlDsaAlgorithm,
) -> Result<Vec<u8>, VerifyError> {
    let name = algorithm.to_string();

    // `Compact` decodes with the same strict base64url alphabet as the other
    // `customJwt` algorithms: no padding and no stray bits.
    let compact = Compact::decode(token);
    if compact.len() != 3 {
        return Err(VerifyError::Parts);
    }
    let header: Vec<u8> = compact
        .part(0)
        .map_err(|_| VerifyError::Encoding("header"))?;
    let payload: Vec<u8> = compact
        .part(1)
        .map_err(|_| VerifyError::Encoding("payload"))?;
    let signature: Vec<u8> = compact
        .part(2)
        .map_err(|_| VerifyError::Encoding("signature"))?;

    let Ok(JsonValue::Object(header)) = serde_json::from_slice(&header) else {
        return Err(VerifyError::Header);
    };
    // No header extension is implemented here, and RFC 7515 §4.1.11 makes a
    // token invalid when it marks one critical that the verifier doesn't know.
    if header.contains_key("crit") {
        return Err(VerifyError::Critical);
    }
    let Some(kid) = header.get("kid").and_then(JsonValue::as_str) else {
        return Err(VerifyError::KidMissing);
    };
    // Everything above read the token alone. This is the first comparison
    // with the provider, and it stays below those checks (see "The order of
    // the checks" above).
    //
    // An exact comparison: `alg` names are case-sensitive (RFC 7515 §4.1.1).
    if header.get("alg").and_then(JsonValue::as_str) != Some(name.as_str()) {
        return Err(VerifyError::Algorithm { expected: name });
    }

    let public_key = find_public_key(jwks, kid, &name)?;
    // `import_key` checks the length for the parameter set, so a key in
    // another encoding, or one for another set, is refused here.
    let key = webcrypto::import_key(
        KeyFormat::RawPublic,
        KeyData::Raw(public_key),
        ImportKeyAlgorithm::MlDsa(algorithm),
        false,
        IndexSet::from([KeyUsage::Verify]),
    )
    .map_err(|_| VerifyError::PublicKey {
        algorithm: name.clone(),
    })?;

    // RFC 9964 §5: the context is the empty string, which is the default.
    let signing_input = format!("{}.{}", &*compact.parts[0], &*compact.parts[1]);
    let verified = webcrypto::verify(
        SignVerifyAlgorithm::MlDsa {
            algorithm,
            params: ContextParams::default(),
        },
        &key,
        &signature,
        signing_input.as_bytes(),
    )
    .map_err(|_| VerifyError::Signature)?;
    if !verified {
        return Err(VerifyError::Signature);
    }
    Ok(payload)
}

/// The raw public key of the one `AKP` key in `jwks` with this `kid` and
/// `alg`. Keys of any other type are never considered.
fn find_public_key(jwks: &[u8], kid: &str, algorithm: &str) -> Result<Vec<u8>, VerifyError> {
    let Ok(JsonValue::Object(jwks)) = serde_json::from_slice(jwks) else {
        return Err(VerifyError::Jwks);
    };
    let Some(JsonValue::Array(keys)) = jwks.get("keys") else {
        return Err(VerifyError::Jwks);
    };
    let member = |key: &JsonValue, name: &str| -> Option<String> {
        key.get(name).and_then(JsonValue::as_str).map(str::to_owned)
    };
    let mut matching = keys.iter().filter(|key| {
        member(key, "kty").as_deref() == Some(AKP)
            && member(key, "kid").as_deref() == Some(kid)
            // RFC 9964 §3 requires `alg` on every AKP key.
            && member(key, "alg").as_deref() == Some(algorithm)
            // RFC 9964 §3: `priv` must not be present in a public key.
            && key.get("priv").is_none()
    });
    let Some(key) = matching.next() else {
        return Err(VerifyError::KeyNotFound {
            algorithm: algorithm.to_owned(),
        });
    };
    if matching.next().is_some() {
        return Err(VerifyError::KeyAmbiguous {
            algorithm: algorithm.to_owned(),
        });
    }
    member(key, "pub")
        .and_then(|public_key| Vec::<u8>::from_base64(&public_key).ok())
        .ok_or_else(|| VerifyError::PublicKey {
            algorithm: algorithm.to_owned(),
        })
}

/// Parses a verified payload into claims, with the deserializer the other
/// `customJwt` algorithms use, so a claim means the same on either path.
pub fn claims_from_payload(payload: &[u8]) -> anyhow::Result<ClaimsSet<JsonValue>> {
    Ok(serde_json::from_slice(payload)?)
}

/// Removes the `kty: "AKP"` keys from a JWKS.
///
/// `biscuit` fails to parse a whole key set when one key has a type it
/// doesn't know. A provider configured for RS256 or ES256 never uses an AKP
/// key, so its key set is parsed without them. Returns `None` when there is
/// nothing to remove, and the caller parses the bytes it already has.
pub fn without_akp_keys(jwks: &[u8]) -> Option<Vec<u8>> {
    // Most key sets hold no AKP key: don't parse them a second time.
    if !jwks
        .windows(AKP.len())
        .any(|window| window == AKP.as_bytes())
    {
        return None;
    }
    let Ok(JsonValue::Object(mut jwks)) = serde_json::from_slice(jwks) else {
        return None;
    };
    let Some(JsonValue::Array(keys)) = jwks.get_mut("keys") else {
        return None;
    };
    let before = keys.len();
    keys.retain(|key| key.get("kty").and_then(JsonValue::as_str) != Some(AKP));
    if keys.len() == before {
        return None;
    }
    serde_json::to_vec(&jwks).ok()
}
