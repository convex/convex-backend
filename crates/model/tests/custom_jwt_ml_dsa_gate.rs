//! When a deployment may store an ML-DSA `customJwt` provider.
//!
//! The rule is `common::auth::refuse_new_ml_dsa_algorithms`. With the
//! `CUSTOM_JWT_ML_DSA` knob off, a deployment can't start using an ML-DSA
//! algorithm, and it can still change the providers it has.

use common::{
    auth::{
        refuse_new_ml_dsa_algorithms,
        refuse_new_ml_dsa_algorithms_with_knob,
        AuthInfo,
        SignatureAlgorithm,
    },
    knobs::CUSTOM_JWT_ML_DSA,
};
use errors::ErrorMetadataAnyhowExt;
use openidconnect::IssuerUrl;

const ML_DSA: [(SignatureAlgorithm, &str); 3] = [
    (SignatureAlgorithm::MlDsa44, "ML-DSA-44"),
    (SignatureAlgorithm::MlDsa65, "ML-DSA-65"),
    (SignatureAlgorithm::MlDsa87, "ML-DSA-87"),
];
const ISSUER: &str = "https://issuer.example.com";

fn custom_jwt(algorithm: SignatureAlgorithm, issuer: &str) -> AuthInfo {
    AuthInfo::CustomJwt {
        application_id: Some("the-app".to_string()),
        issuer: IssuerUrl::new(issuer.to_string()).unwrap(),
        jwks: format!("{issuer}/.well-known/jwks.json"),
        algorithm,
    }
}

fn oidc() -> AuthInfo {
    AuthInfo::Oidc {
        application_id: "the-app".to_string(),
        domain: IssuerUrl::new("https://oidc.example.com".to_string()).unwrap(),
    }
}

/// Providers with no ML-DSA algorithm: one of each other kind.
fn classic_providers() -> Vec<AuthInfo> {
    vec![
        custom_jwt(SignatureAlgorithm::RS256, ISSUER),
        custom_jwt(SignatureAlgorithm::ES256, ISSUER),
        oidc(),
    ]
}

#[track_caller]
fn assert_refused(result: anyhow::Result<()>, name: &str) {
    let error = result.expect_err(name);
    assert!(error.is_bad_request(), "{error:#}");
    assert_eq!(error.short_msg(), "MlDsaNotEnabled");
    assert_eq!(
        error.msg(),
        format!("This backend does not accept {name} customJwt providers yet.")
    );
}

/// This test sets nothing: it reads the knob the way the backend does. No
/// test run sets `CUSTOM_JWT_ML_DSA`, so this is the shipped default.
#[test]
fn by_default_a_deployment_cannot_start_using_ml_dsa() -> anyhow::Result<()> {
    assert!(
        !*CUSTOM_JWT_ML_DSA,
        "CUSTOM_JWT_ML_DSA must be off by default, and unset when the tests run"
    );
    for (algorithm, name) in ML_DSA {
        let new = vec![custom_jwt(algorithm, ISSUER)];
        assert_refused(refuse_new_ml_dsa_algorithms(&[], &new), name);
        assert_refused(
            refuse_new_ml_dsa_algorithms(&classic_providers(), &new),
            name,
        );
        // The same call passes for a deployment that already uses the
        // algorithm, so the refusals above come from the rule.
        refuse_new_ml_dsa_algorithms(&new, &new)?;
    }
    refuse_new_ml_dsa_algorithms(&[], &classic_providers())?;
    Ok(())
}

/// What re-evaluating a deployed auth config needs: an environment variable
/// or canonical URL change may alter a provider, and it must still be stored.
#[test]
fn with_the_knob_off_a_deployment_keeps_the_algorithms_it_uses() -> anyhow::Result<()> {
    let stored = vec![
        custom_jwt(SignatureAlgorithm::ES256, ISSUER),
        custom_jwt(SignatureAlgorithm::MlDsa44, ISSUER),
    ];
    let moved = custom_jwt(SignatureAlgorithm::MlDsa44, "https://moved.example.com");
    for new in [
        // The same providers again.
        stored.clone(),
        // The ML-DSA provider's issuer and key set URL changed.
        vec![stored[0].clone(), moved.clone()],
        // A second provider for the algorithm it already uses.
        vec![stored[0].clone(), stored[1].clone(), moved],
        // The ML-DSA provider is removed.
        vec![stored[0].clone()],
        vec![],
    ] {
        refuse_new_ml_dsa_algorithms_with_knob(false, &stored, &new)?;
    }
    Ok(())
}

#[test]
fn with_the_knob_off_an_algorithm_no_stored_provider_uses_is_refused() {
    let ml_dsa_44 = custom_jwt(SignatureAlgorithm::MlDsa44, ISSUER);
    let ml_dsa_65 = custom_jwt(SignatureAlgorithm::MlDsa65, ISSUER);
    let ml_dsa_87 = custom_jwt(SignatureAlgorithm::MlDsa87, ISSUER);

    // Using one ML-DSA algorithm doesn't open the others.
    let stored = vec![ml_dsa_44.clone()];
    assert_refused(
        refuse_new_ml_dsa_algorithms_with_knob(false, &stored, &[ml_dsa_44.clone(), ml_dsa_65]),
        "ML-DSA-65",
    );
    assert_refused(
        refuse_new_ml_dsa_algorithms_with_knob(false, &stored, &[ml_dsa_87]),
        "ML-DSA-87",
    );
    // Once a deployment has removed its ML-DSA provider, adding it back is
    // starting again.
    assert_refused(
        refuse_new_ml_dsa_algorithms_with_knob(false, &classic_providers(), &[ml_dsa_44]),
        "ML-DSA-44",
    );
}

#[test]
fn with_the_knob_on_every_ml_dsa_algorithm_is_accepted() -> anyhow::Result<()> {
    let all: Vec<AuthInfo> = ML_DSA
        .into_iter()
        .map(|(algorithm, _)| custom_jwt(algorithm, ISSUER))
        .collect();
    refuse_new_ml_dsa_algorithms_with_knob(true, &[], &all)?;
    refuse_new_ml_dsa_algorithms_with_knob(true, &classic_providers(), &all)?;
    // The same providers are refused with it off, so the setting decides.
    assert_refused(
        refuse_new_ml_dsa_algorithms_with_knob(false, &[], &all),
        "ML-DSA-44",
    );
    Ok(())
}

#[test]
fn the_other_providers_never_depend_on_the_knob() -> anyhow::Result<()> {
    for enabled in [false, true] {
        refuse_new_ml_dsa_algorithms_with_knob(enabled, &[], &classic_providers())?;
        refuse_new_ml_dsa_algorithms_with_knob(
            enabled,
            &classic_providers(),
            &classic_providers(),
        )?;
        refuse_new_ml_dsa_algorithms_with_knob(enabled, &classic_providers(), &[])?;
    }
    Ok(())
}
