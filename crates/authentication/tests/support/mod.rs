//! Signers for the `customJwt` tests. Nothing here is test-only API of the
//! crate: tokens are built by hand, the way an outside issuer would.
#![allow(dead_code)]

use aws_lc_rs::{
    rand::SystemRandom,
    signature::{
        EcdsaKeyPair,
        KeyPair,
        PqdsaKeyPair,
        PqdsaSigningAlgorithm,
        ECDSA_P256_SHA256_FIXED_SIGNING,
        ML_DSA_44_SIGNING,
        ML_DSA_65_SIGNING,
    },
};
use serde_json::{
    json,
    Value as JsonValue,
};

pub fn b64(bytes: impl AsRef<[u8]>) -> String {
    base64::encode_config(bytes, base64::URL_SAFE_NO_PAD)
}

/// Decodes base64url without padding. Tests use it to alter a part of a token
/// they made themselves.
pub fn unb64(encoded: &str) -> Vec<u8> {
    base64::decode_config(encoded, base64::URL_SAFE_NO_PAD).expect("test built bad base64url")
}

pub fn jwks(keys: Vec<JsonValue>) -> Vec<u8> {
    serde_json::to_vec(&json!({ "keys": keys })).unwrap()
}

/// An ML-DSA issuer with one key.
pub struct MlDsaSigner {
    key_pair: PqdsaKeyPair,
    pub algorithm: &'static str,
    pub kid: String,
}

impl MlDsaSigner {
    pub fn ml_dsa_44() -> Self {
        Self::new(&ML_DSA_44_SIGNING, "ML-DSA-44")
    }

    pub fn ml_dsa_65() -> Self {
        Self::new(&ML_DSA_65_SIGNING, "ML-DSA-65")
    }

    fn new(signing: &'static PqdsaSigningAlgorithm, algorithm: &'static str) -> Self {
        let key_pair = PqdsaKeyPair::from_seed(signing, &[7; 32]).unwrap();
        Self {
            key_pair,
            algorithm,
            kid: format!("{algorithm}-test-key"),
        }
    }

    /// The raw FIPS 204 public key.
    pub fn public_key(&self) -> Vec<u8> {
        self.key_pair.public_key().as_ref().to_vec()
    }

    /// The same public key as a SubjectPublicKeyInfo document, which is not
    /// what a JWK's `pub` holds.
    pub fn public_key_spki(&self) -> Vec<u8> {
        use aws_lc_rs::encoding::AsDer;
        self.key_pair
            .public_key()
            .as_der()
            .unwrap()
            .as_ref()
            .to_vec()
    }

    pub fn jwk(&self) -> JsonValue {
        json!({
            "kty": "AKP",
            "alg": self.algorithm,
            "kid": self.kid,
            "use": "sig",
            "pub": b64(self.public_key()),
        })
    }

    /// The usual header for this key.
    pub fn header(&self) -> JsonValue {
        json!({ "alg": self.algorithm, "typ": "JWT", "kid": self.kid })
    }

    /// A compact JWS with a real signature over exactly this header and
    /// payload, whatever the header says.
    pub fn sign(&self, header: &JsonValue, payload: &[u8]) -> String {
        self.sign_input(&format!(
            "{}.{}",
            b64(serde_json::to_vec(header).unwrap()),
            b64(payload)
        ))
    }

    /// A compact JWS with a real signature over exactly these characters,
    /// which need not be well-formed base64url.
    pub fn sign_input(&self, signing_input: &str) -> String {
        let mut signature = vec![0; self.key_pair.algorithm().signature_len()];
        let len = self
            .key_pair
            .sign(signing_input.as_bytes(), &mut signature)
            .unwrap();
        signature.truncate(len);
        format!("{signing_input}.{}", b64(signature))
    }

    pub fn sign_claims(&self, claims: &JsonValue) -> String {
        self.sign(&self.header(), &serde_json::to_vec(claims).unwrap())
    }
}

/// An ES256 issuer with one key.
pub struct Es256Signer {
    key_pair: EcdsaKeyPair,
    pub kid: String,
}

impl Es256Signer {
    pub fn new() -> Self {
        let key_pair = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
        Self {
            key_pair,
            kid: "ES256-test-key".to_string(),
        }
    }

    pub fn jwk(&self) -> JsonValue {
        // Uncompressed SEC1 point: 0x04 || x || y.
        let point = self.key_pair.public_key().as_ref();
        assert_eq!(point.len(), 65);
        json!({
            "kty": "EC",
            "crv": "P-256",
            "alg": "ES256",
            "kid": self.kid,
            "use": "sig",
            "x": b64(&point[1..33]),
            "y": b64(&point[33..65]),
        })
    }

    pub fn sign_claims(&self, claims: &JsonValue) -> String {
        let header = json!({ "alg": "ES256", "typ": "JWT", "kid": self.kid });
        let signing_input = format!(
            "{}.{}",
            b64(serde_json::to_vec(&header).unwrap()),
            b64(serde_json::to_vec(claims).unwrap())
        );
        let signature = self
            .key_pair
            .sign(&SystemRandom::new(), signing_input.as_bytes())
            .unwrap();
        format!("{signing_input}.{}", b64(signature))
    }
}
