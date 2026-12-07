//! The ML-DSA `customJwt` algorithm names: how they are spelled in an auth
//! config and in a stored provider.

use common::auth::{
    AuthInfo,
    SerializedAuthInfo,
    SignatureAlgorithm,
};
use serde_json::json;

const ML_DSA: [(SignatureAlgorithm, &str); 3] = [
    (SignatureAlgorithm::MlDsa44, "ML-DSA-44"),
    (SignatureAlgorithm::MlDsa65, "ML-DSA-65"),
    (SignatureAlgorithm::MlDsa87, "ML-DSA-87"),
];

fn custom_jwt(algorithm: SignatureAlgorithm) -> SerializedAuthInfo {
    SerializedAuthInfo::CustomJwt {
        application_id: Some("the-app".to_string()),
        issuer: "https://issuer.example.com".to_string(),
        jwks: "https://issuer.example.com/.well-known/jwks.json".to_string(),
        algorithm,
    }
}

#[test]
fn each_name_round_trips_through_its_stored_form() -> anyhow::Result<()> {
    for (algorithm, name) in ML_DSA {
        assert_eq!(algorithm.as_str(), name);
        assert!(algorithm.is_ml_dsa());
        // The stored form is the JSON string, quotes included, as for RS256.
        let stored = String::from(algorithm);
        assert_eq!(stored, format!("\"{name}\""));
        assert_eq!(stored.parse::<SignatureAlgorithm>()?, algorithm);
    }
    assert_eq!(String::from(SignatureAlgorithm::ES256), "\"ES256\"");
    assert!(!SignatureAlgorithm::ES256.is_ml_dsa());
    assert!(!SignatureAlgorithm::RS256.is_ml_dsa());
    Ok(())
}

#[test]
fn names_are_matched_exactly() {
    for name in [
        "\"ml-dsa-44\"",
        "\"MLDSA44\"",
        "\"ML-DSA-45\"",
        "\"MlDsa44\"",
    ] {
        assert!(name.parse::<SignatureAlgorithm>().is_err(), "{name}");
    }
}

#[test]
fn an_auth_config_spells_the_names_as_rfc_9964_does() -> anyhow::Result<()> {
    for (algorithm, name) in ML_DSA {
        let provider = json!({
            "type": "customJwt",
            "applicationID": "the-app",
            "issuer": "https://issuer.example.com",
            "jwks": "https://issuer.example.com/.well-known/jwks.json",
            "algorithm": name,
        });
        let parsed: SerializedAuthInfo = serde_json::from_value(provider.clone())?;
        assert_eq!(parsed, custom_jwt(algorithm));
        assert_eq!(serde_json::to_value(&parsed)?, provider);
    }
    Ok(())
}

/// Reading a provider out of an auth config never depends on a knob. Whether
/// a deployment may store it is decided where providers are stored.
#[test]
fn an_auth_config_that_names_ml_dsa_is_read_as_written() -> anyhow::Result<()> {
    for (algorithm, _) in ML_DSA {
        let AuthInfo::CustomJwt {
            algorithm: read, ..
        } = AuthInfo::try_from(custom_jwt(algorithm))?
        else {
            panic!("not a customJwt provider");
        };
        assert_eq!(read, algorithm);
    }
    Ok(())
}
