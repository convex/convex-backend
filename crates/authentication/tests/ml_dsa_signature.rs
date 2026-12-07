//! The signature layer of ML-DSA `customJwt` verification:
//! `authentication::ml_dsa::verify_compact`, and the two helpers next to it.
//!
//! Every refusal below is tested with an input that passes all the other
//! checks, so each test fails only for the check it names.

mod support;

use authentication::ml_dsa::{
    claims_from_payload,
    verify_compact,
    without_akp_keys,
    VerifyError,
};
use serde_json::{
    json,
    Value as JsonValue,
};
use support::{
    b64,
    jwks,
    unb64,
    Es256Signer,
    MlDsaSigner,
};
use webcrypto::ml_dsa::MlDsaAlgorithm;

const PAYLOAD: &[u8] = br#"{"sub":"user"}"#;

fn key_not_found(algorithm: &str) -> VerifyError {
    VerifyError::KeyNotFound {
        algorithm: algorithm.to_string(),
    }
}

fn wrong_algorithm(expected: &str) -> VerifyError {
    VerifyError::Algorithm {
        expected: expected.to_string(),
    }
}

fn bad_public_key(algorithm: &str) -> VerifyError {
    VerifyError::PublicKey {
        algorithm: algorithm.to_string(),
    }
}

/// Replaces the signature part of a token.
fn with_signature(token: &str, signature: &str) -> String {
    let (signing_input, _) = token.rsplit_once('.').unwrap();
    format!("{signing_input}.{signature}")
}

fn signature_of(token: &str) -> &str {
    token.rsplit_once('.').unwrap().1
}

/// RFC 9964 Appendix A.1: the example public keys and JWSs, with `priv`
/// removed. Their payload is a sentence, not a set of claims.
#[test]
fn rfc_9964_examples_verify_and_return_the_payload() {
    let examples = [
        (
            MlDsaAlgorithm::MlDsa44,
            include_str!("rfc9964/ml_dsa_44.json"),
        ),
        (
            MlDsaAlgorithm::MlDsa65,
            include_str!("rfc9964/ml_dsa_65.json"),
        ),
        (
            MlDsaAlgorithm::MlDsa87,
            include_str!("rfc9964/ml_dsa_87.json"),
        ),
    ];
    for (algorithm, example) in examples {
        let example: JsonValue = serde_json::from_str(example).unwrap();
        assert!(example["jwk"].get("priv").is_none());
        let token = example["jws"].as_str().unwrap();
        let payload = verify_compact(token, &jwks(vec![example["jwk"].clone()]), algorithm);
        assert_eq!(
            payload.as_deref(),
            Ok("It\u{2019}s a dangerous business, Frodo, going out your door.".as_bytes()),
            "{algorithm}"
        );
    }
}

#[test]
fn a_token_from_the_configured_key_verifies() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    assert_eq!(
        verify_compact(&token, &jwks(vec![signer.jwk()]), MlDsaAlgorithm::MlDsa44).as_deref(),
        Ok(PAYLOAD)
    );
}

#[test]
fn a_token_without_a_signature_part_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let (signing_input, _) = token.rsplit_once('.').unwrap();
    assert_eq!(
        verify_compact(
            signing_input,
            &jwks(vec![signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::Parts)
    );
}

/// A JWE has five parts. The first three here are a token that verifies.
#[test]
fn a_five_part_token_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    assert_eq!(
        verify_compact(
            &format!("{token}.AA.AA"),
            &jwks(vec![signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::Parts)
    );
}

/// Pads base64url the way a lenient decoder accepts it.
fn padded(encoded: &str) -> String {
    let padding = (4 - encoded.len() % 4) % 4;
    assert!(padding > 0, "pick an input whose encoding takes padding");
    format!("{encoded}{}", "=".repeat(padding))
}

/// A lenient base64 decoder accepts `=` padding, which would let one token be
/// written two ways.
#[test]
fn a_padded_signature_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    assert_eq!(
        verify_compact(
            &with_signature(&token, &padded(signature_of(&token))),
            &jwks(vec![signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::Encoding("signature"))
    );
}

/// The last character of a 2,420-byte signature carries two bits that encode
/// nothing. A lenient decoder ignores them, so it reads four spellings as the
/// same signature.
#[test]
fn a_signature_with_stray_bits_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let keys = jwks(vec![signer.jwk()]);
    let token = signer.sign(&signer.header(), PAYLOAD);
    let signature = signature_of(&token);
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let last = signature.as_bytes()[signature.len() - 1];
    let index = ALPHABET.iter().position(|&c| c == last).unwrap();
    assert_eq!(index % 4, 0, "the canonical spelling has no stray bits");
    let respelled = format!(
        "{}{}",
        &signature[..signature.len() - 1],
        ALPHABET[index + 1] as char
    );
    // The same bytes to a decoder that ignores the stray bits.
    assert_eq!(
        base64::decode_config(
            &respelled,
            base64::URL_SAFE_NO_PAD.decode_allow_trailing_bits(true)
        )
        .unwrap(),
        unb64(signature)
    );
    assert_eq!(
        verify_compact(
            &with_signature(&token, &respelled),
            &keys,
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::Encoding("signature"))
    );
}

/// The signature below is real, over the padded characters, so only the
/// header's encoding is wrong.
#[test]
fn a_padded_header_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let header = b64(serde_json::to_vec(&signer.header()).unwrap());
    let token = signer.sign_input(&format!("{}.{}", padded(&header), b64(PAYLOAD)));
    assert_eq!(
        verify_compact(&token, &jwks(vec![signer.jwk()]), MlDsaAlgorithm::MlDsa44),
        Err(VerifyError::Encoding("header"))
    );
}

#[test]
fn a_padded_payload_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let header = b64(serde_json::to_vec(&signer.header()).unwrap());
    let token = signer.sign_input(&format!("{header}.{}", padded(&b64(PAYLOAD))));
    assert_eq!(
        verify_compact(&token, &jwks(vec![signer.jwk()]), MlDsaAlgorithm::MlDsa44),
        Err(VerifyError::Encoding("payload"))
    );
}

/// A header that is JSON, but not an object.
#[test]
fn a_header_that_is_not_an_object_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let keys = jwks(vec![signer.jwk()]);
    for header in [&b"[]"[..], b"\"ML-DSA-44\"", b"not json"] {
        let token = signer.sign_input(&format!("{}.{}", b64(header), b64(PAYLOAD)));
        assert_eq!(
            verify_compact(&token, &keys, MlDsaAlgorithm::MlDsa44),
            Err(VerifyError::Header)
        );
    }
}

#[test]
fn bytes_after_the_signature_are_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let mut signature = unb64(signature_of(&token));
    signature.push(0);
    assert_eq!(
        verify_compact(
            &with_signature(&token, &b64(signature)),
            &jwks(vec![signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::Signature)
    );
}

#[test]
fn an_altered_signature_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let mut signature = unb64(signature_of(&token));
    signature[0] ^= 1;
    assert_eq!(
        verify_compact(
            &with_signature(&token, &b64(signature)),
            &jwks(vec![signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::Signature)
    );
}

#[test]
fn a_signature_over_another_payload_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let other = signer.sign(&signer.header(), br#"{"sub":"admin"}"#);
    let (other_signing_input, _) = other.rsplit_once('.').unwrap();
    assert_eq!(
        verify_compact(
            &format!("{other_signing_input}.{}", signature_of(&token)),
            &jwks(vec![signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::Signature)
    );
}

/// The signature is a real ML-DSA-44 one and the `kid` names the AKP key:
/// only the header's `alg` is wrong.
#[test]
fn the_header_alg_must_be_the_configured_one() {
    let signer = MlDsaSigner::ml_dsa_44();
    let keys = jwks(vec![signer.jwk()]);
    for alg in [
        json!("ES256"),
        json!("ml-dsa-44"),
        json!("none"),
        json!(null),
    ] {
        let token = signer.sign(&json!({ "alg": alg, "kid": signer.kid }), PAYLOAD);
        assert_eq!(
            verify_compact(&token, &keys, MlDsaAlgorithm::MlDsa44),
            Err(wrong_algorithm("ML-DSA-44")),
            "{alg}"
        );
    }
    let token = signer.sign(&json!({ "kid": signer.kid }), PAYLOAD);
    assert_eq!(
        verify_compact(&token, &keys, MlDsaAlgorithm::MlDsa44),
        Err(wrong_algorithm("ML-DSA-44"))
    );
}

#[test]
fn a_token_for_another_parameter_set_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    assert_eq!(
        verify_compact(&token, &jwks(vec![signer.jwk()]), MlDsaAlgorithm::MlDsa65),
        Err(wrong_algorithm("ML-DSA-65"))
    );
}

#[test]
fn a_critical_header_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let header = json!({ "alg": "ML-DSA-44", "kid": signer.kid, "crit": ["exp"], "exp": 1 });
    let token = signer.sign(&header, PAYLOAD);
    assert_eq!(
        verify_compact(&token, &jwks(vec![signer.jwk()]), MlDsaAlgorithm::MlDsa44),
        Err(VerifyError::Critical)
    );
}

#[test]
fn a_token_without_a_kid_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&json!({ "alg": "ML-DSA-44" }), PAYLOAD);
    assert_eq!(
        verify_compact(&token, &jwks(vec![signer.jwk()]), MlDsaAlgorithm::MlDsa44),
        Err(VerifyError::KidMissing)
    );
}

#[test]
fn a_kid_that_no_key_has_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&json!({ "alg": "ML-DSA-44", "kid": "other" }), PAYLOAD);
    assert_eq!(
        verify_compact(&token, &jwks(vec![signer.jwk()]), MlDsaAlgorithm::MlDsa44),
        Err(key_not_found("ML-DSA-44"))
    );
}

#[test]
fn two_keys_with_the_kid_are_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    assert_eq!(
        verify_compact(
            &token,
            &jwks(vec![signer.jwk(), signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        ),
        Err(VerifyError::KeyAmbiguous {
            algorithm: "ML-DSA-44".to_string()
        })
    );
}

/// Keys of other types are skipped, even with the token's `kid`.
#[test]
fn only_akp_keys_are_considered() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let mut ec = Es256Signer::new().jwk();
    ec["kid"] = json!(signer.kid);
    assert_eq!(
        verify_compact(
            &token,
            &jwks(vec![ec.clone(), signer.jwk()]),
            MlDsaAlgorithm::MlDsa44
        )
        .as_deref(),
        Ok(PAYLOAD)
    );
    assert_eq!(
        verify_compact(&token, &jwks(vec![ec]), MlDsaAlgorithm::MlDsa44),
        Err(key_not_found("ML-DSA-44"))
    );
    // The right key bytes under another key type are not an AKP key either.
    let mut mislabelled = signer.jwk();
    mislabelled["kty"] = json!("OKP");
    assert_eq!(
        verify_compact(&token, &jwks(vec![mislabelled]), MlDsaAlgorithm::MlDsa44),
        Err(key_not_found("ML-DSA-44"))
    );
}

/// RFC 9964 requires `alg` on an AKP key. It must be the configured one.
#[test]
fn the_key_alg_must_be_the_configured_one() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    // A 1,312-byte ML-DSA-44 key labelled ML-DSA-65, at an ML-DSA-44 provider.
    let mut labelled_65 = signer.jwk();
    labelled_65["alg"] = json!("ML-DSA-65");
    assert_eq!(
        verify_compact(&token, &jwks(vec![labelled_65]), MlDsaAlgorithm::MlDsa44),
        Err(key_not_found("ML-DSA-44"))
    );
    let mut unlabelled = signer.jwk();
    unlabelled.as_object_mut().unwrap().remove("alg");
    assert_eq!(
        verify_compact(&token, &jwks(vec![unlabelled]), MlDsaAlgorithm::MlDsa44),
        Err(key_not_found("ML-DSA-44"))
    );
}

/// A JWK that carries `priv` is a private key, which a JWKS must not hold.
#[test]
fn a_key_with_priv_is_not_used() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let mut private = signer.jwk();
    private["priv"] = json!(b64([7; 32]));
    assert_eq!(
        verify_compact(&token, &jwks(vec![private]), MlDsaAlgorithm::MlDsa44),
        Err(key_not_found("ML-DSA-44"))
    );
}

/// A key and a token that both say ML-DSA-65, where the key's bytes are an
/// ML-DSA-44 key: only the length of `pub` gives it away.
#[test]
fn a_key_of_the_wrong_length_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let mut key = signer.jwk();
    key["alg"] = json!("ML-DSA-65");
    let token = signer.sign(&json!({ "alg": "ML-DSA-65", "kid": signer.kid }), PAYLOAD);
    assert_eq!(
        verify_compact(&token, &jwks(vec![key]), MlDsaAlgorithm::MlDsa65),
        Err(bad_public_key("ML-DSA-65"))
    );
}

/// `pub` is the raw public key. The same key as a SubjectPublicKeyInfo
/// document is refused.
#[test]
fn a_key_in_another_encoding_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let mut key = signer.jwk();
    key["pub"] = json!(b64(signer.public_key_spki()));
    assert_eq!(
        verify_compact(&token, &jwks(vec![key]), MlDsaAlgorithm::MlDsa44),
        Err(bad_public_key("ML-DSA-44"))
    );
}

#[test]
fn a_padded_pub_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    let mut key = signer.jwk();
    // 1,312 bytes encode to a length that takes two `=` of padding.
    key["pub"] = json!(format!("{}==", b64(signer.public_key())));
    assert_eq!(
        verify_compact(&token, &jwks(vec![key]), MlDsaAlgorithm::MlDsa44),
        Err(bad_public_key("ML-DSA-44"))
    );
}

#[test]
fn a_key_set_without_a_keys_array_is_refused() {
    let signer = MlDsaSigner::ml_dsa_44();
    let token = signer.sign(&signer.header(), PAYLOAD);
    for body in [&b"not json"[..], br#"{"keys":{}}"#, br#"[]"#] {
        assert_eq!(
            verify_compact(&token, body, MlDsaAlgorithm::MlDsa44),
            Err(VerifyError::Jwks)
        );
    }
}

#[test]
fn without_akp_keys_removes_only_akp_keys() {
    let ec = Es256Signer::new().jwk();
    let akp = MlDsaSigner::ml_dsa_44().jwk();

    // Nothing to remove: the caller keeps the bytes it has.
    assert_eq!(without_akp_keys(&jwks(vec![ec.clone()])), None);
    assert_eq!(without_akp_keys(b"not json, but it says AKP"), None);
    // "AKP" in a key that is not an AKP key.
    let mut named_akp = ec.clone();
    named_akp["kid"] = json!("AKP");
    assert_eq!(without_akp_keys(&jwks(vec![named_akp])), None);

    let remaining = |keys: Vec<JsonValue>| -> JsonValue {
        serde_json::from_slice(&without_akp_keys(&jwks(keys)).unwrap()).unwrap()
    };
    assert_eq!(
        remaining(vec![akp.clone(), ec.clone(), akp.clone()]),
        json!({ "keys": [ec] })
    );
    assert_eq!(remaining(vec![akp]), json!({ "keys": [] }));
}

/// A payload that verifies is still refused when it isn't a set of claims.
/// It is never read as an empty set.
#[test]
fn claims_from_payload_refuses_what_is_not_a_set_of_claims() -> anyhow::Result<()> {
    let claims = claims_from_payload(br#"{"iss":"https://issuer.example.com","role":"admin"}"#)?;
    assert_eq!(
        claims.registered.issuer.as_deref(),
        Some("https://issuer.example.com")
    );
    assert_eq!(claims.private["role"], json!("admin"));

    for payload in [
        // A registered claim of the wrong type.
        &br#"{"iss":"https://issuer.example.com","exp":"tomorrow"}"#[..],
        br#"["iss"]"#,
        br#""iss""#,
        b"not json",
        b"",
    ] {
        assert!(
            claims_from_payload(payload).is_err(),
            "{}",
            String::from_utf8_lossy(payload)
        );
    }
    Ok(())
}
