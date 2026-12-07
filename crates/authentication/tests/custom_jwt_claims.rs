//! `validate_id_token` for `customJwt` providers, for an ML-DSA algorithm and
//! for ES256: the same claim checks apply after either signature check.
//!
//! The key set is a `data:` URL, so nothing is fetched.

mod support;

use std::time::{
    Duration,
    SystemTime,
};

use authentication::{
    validate_id_token,
    AuthIdToken,
};
use common::auth::{
    AuthInfo,
    SignatureAlgorithm,
};
use errors::ErrorMetadataAnyhowExt;
use keybroker::UserIdentity;
use oauth2::{
    HttpRequest,
    HttpResponse,
};
use openidconnect::IssuerUrl;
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

const ISSUER: &str = "https://issuer.example.com";
const APPLICATION_ID: &str = "the-app";
/// The time every test runs at, in seconds since the epoch.
const NOW: u64 = 1_800_000_000;

fn data_url(jwks: &[u8]) -> String {
    format!(
        "data:text/plain;charset=utf-8;base64,{}",
        base64::encode(jwks)
    )
}

fn provider(algorithm: SignatureAlgorithm, jwks: &[u8]) -> AuthInfo {
    AuthInfo::CustomJwt {
        application_id: Some(APPLICATION_ID.to_string()),
        issuer: IssuerUrl::new(ISSUER.to_string()).unwrap(),
        jwks: data_url(jwks),
        algorithm,
    }
}

/// Claims that pass every check.
fn fresh_claims() -> JsonValue {
    json!({
        "iss": ISSUER,
        "aud": APPLICATION_ID,
        "sub": "user-1",
        "iat": NOW - 60,
        "exp": NOW + 60,
    })
}

fn without(mut claims: JsonValue, name: &str) -> JsonValue {
    claims.as_object_mut().unwrap().remove(name);
    claims
}

async fn validate(token: String, provider: AuthInfo) -> anyhow::Result<UserIdentity> {
    validate_redacting(token, provider, false).await
}

/// `redact` is what a production deployment sets: errors that would tell a
/// client about the provider are replaced.
async fn validate_redacting(
    token: String,
    provider: AuthInfo,
    redact: bool,
) -> anyhow::Result<UserIdentity> {
    async fn no_network(_request: HttpRequest) -> Result<HttpResponse, std::io::Error> {
        Err(std::io::Error::other("these tests fetch nothing"))
    }
    validate_id_token(
        AuthIdToken(token),
        no_network,
        vec![provider],
        SystemTime::UNIX_EPOCH + Duration::from_secs(NOW),
        redact,
    )
    .await
}

/// One issuer per algorithm under test, behind the same interface.
enum Issuer {
    MlDsa44(MlDsaSigner),
    Es256(Es256Signer),
}

impl Issuer {
    fn all() -> Vec<Issuer> {
        vec![
            Issuer::MlDsa44(MlDsaSigner::ml_dsa_44()),
            Issuer::Es256(Es256Signer::new()),
        ]
    }

    fn name(&self) -> &'static str {
        match self {
            Issuer::MlDsa44(_) => "ML-DSA-44",
            Issuer::Es256(_) => "ES256",
        }
    }

    fn sign(&self, claims: &JsonValue) -> String {
        match self {
            Issuer::MlDsa44(signer) => signer.sign_claims(claims),
            Issuer::Es256(signer) => signer.sign_claims(claims),
        }
    }

    fn provider(&self) -> AuthInfo {
        match self {
            Issuer::MlDsa44(signer) => {
                provider(SignatureAlgorithm::MlDsa44, &jwks(vec![signer.jwk()]))
            },
            Issuer::Es256(signer) => provider(SignatureAlgorithm::ES256, &jwks(vec![signer.jwk()])),
        }
    }
}

#[tokio::test]
async fn a_fresh_token_gives_the_identity() -> anyhow::Result<()> {
    for issuer in Issuer::all() {
        let token = issuer.sign(&fresh_claims());
        let identity = validate(token.clone(), issuer.provider()).await?;
        assert_eq!(identity.subject, "user-1", "{}", issuer.name());
        assert_eq!(identity.issuer, ISSUER, "{}", issuer.name());
        assert_eq!(
            identity.expiration,
            SystemTime::UNIX_EPOCH + Duration::from_secs(NOW + 60),
            "{}",
            issuer.name()
        );
        assert_eq!(identity.original_token, token, "{}", issuer.name());
    }
    Ok(())
}

/// Each of these tokens has a valid signature. Only one claim is wrong.
#[tokio::test]
async fn a_token_with_a_bad_claim_is_refused() -> anyhow::Result<()> {
    let mut expired = fresh_claims();
    expired["exp"] = json!(NOW - 10);
    let mut not_yet_valid = fresh_claims();
    not_yet_valid["nbf"] = json!(NOW + 60);
    let mut other_audience = fresh_claims();
    other_audience["aud"] = json!("another-app");
    let cases = [
        ("expired 10 s ago", expired, "Could not validate token"),
        (
            "nbf in the future",
            not_yet_valid,
            "Could not validate token",
        ),
        (
            "no sub",
            without(fresh_claims(), "sub"),
            "Could not verify token claim",
        ),
        (
            "no exp",
            without(fresh_claims(), "exp"),
            "Could not verify token claim",
        ),
        ("another audience", other_audience, "No auth provider found"),
    ];
    for issuer in Issuer::all() {
        // The positive anchor: the same issuer and provider accept fresh claims.
        validate(issuer.sign(&fresh_claims()), issuer.provider()).await?;
        for (case, claims, message) in &cases {
            let error = validate(issuer.sign(claims), issuer.provider())
                .await
                .expect_err(case);
            assert!(
                error.is_unauthenticated(),
                "{} {case}: {error:#}",
                issuer.name()
            );
            assert!(
                error.msg().contains(message),
                "{} {case}: {error:#}",
                issuer.name()
            );
        }
    }
    Ok(())
}

/// A provider configured for ML-DSA-44 never accepts an ES256 token, and the
/// other way round, even when the key set holds a key that verifies it.
#[tokio::test]
async fn a_token_signed_with_another_algorithm_is_refused() -> anyhow::Result<()> {
    let ml_dsa = MlDsaSigner::ml_dsa_44();
    let es256 = Es256Signer::new();
    let both_keys = jwks(vec![es256.jwk(), ml_dsa.jwk()]);
    let ml_dsa_provider = provider(SignatureAlgorithm::MlDsa44, &both_keys);
    let es256_provider = provider(SignatureAlgorithm::ES256, &both_keys);

    // With both keys published, each provider accepts its own algorithm.
    validate(ml_dsa.sign_claims(&fresh_claims()), ml_dsa_provider.clone()).await?;
    validate(es256.sign_claims(&fresh_claims()), es256_provider.clone()).await?;

    let error = validate(es256.sign_claims(&fresh_claims()), ml_dsa_provider)
        .await
        .expect_err("ES256 token at an ML-DSA-44 provider");
    assert!(error.is_unauthenticated(), "{error:#}");
    assert!(
        error
            .msg()
            .contains("the token's 'alg' header is not 'ML-DSA-44'"),
        "{error:#}"
    );

    let error = validate(ml_dsa.sign_claims(&fresh_claims()), es256_provider)
        .await
        .expect_err("ML-DSA-44 token at an ES256 provider");
    assert!(error.is_unauthenticated(), "{error:#}");
    assert!(error.msg().contains("Could not decode token"), "{error:#}");
    Ok(())
}

/// An issuer can publish an ML-DSA key next to its ES256 key without breaking
/// the ES256 provider, which parses the key set with a library that doesn't
/// know the `AKP` key type.
#[tokio::test]
async fn an_es256_provider_ignores_ml_dsa_keys_in_its_key_set() -> anyhow::Result<()> {
    let es256 = Es256Signer::new();
    let ml_dsa = MlDsaSigner::ml_dsa_44();
    for keys in [
        vec![ml_dsa.jwk(), es256.jwk()],
        vec![es256.jwk(), ml_dsa.jwk()],
    ] {
        let identity = validate(
            es256.sign_claims(&fresh_claims()),
            provider(SignatureAlgorithm::ES256, &jwks(keys)),
        )
        .await?;
        assert_eq!(identity.subject, "user-1");
    }
    Ok(())
}

/// An ML-DSA-65 provider refuses a valid ML-DSA-44 token from the same issuer.
#[tokio::test]
async fn a_token_for_another_parameter_set_is_refused() -> anyhow::Result<()> {
    let signer = MlDsaSigner::ml_dsa_44();
    let keys = jwks(vec![signer.jwk()]);
    let token = signer.sign_claims(&fresh_claims());
    validate(token.clone(), provider(SignatureAlgorithm::MlDsa44, &keys)).await?;
    let error = validate(token, provider(SignatureAlgorithm::MlDsa65, &keys))
        .await
        .expect_err("ML-DSA-44 token at an ML-DSA-65 provider");
    assert!(
        error
            .msg()
            .contains("the token's 'alg' header is not 'ML-DSA-65'"),
        "{error:#}"
    );
    Ok(())
}

/// Where errors are redacted, an error that depends on the provider gets the
/// text an ES256 provider gives: it doesn't name the provider's algorithm, or
/// say whether its key set or the signature was the problem.
#[tokio::test]
async fn redacted_errors_say_nothing_about_an_ml_dsa_provider() -> anyhow::Result<()> {
    const REDACTED: &str = "Could not decode token. The JWT's 'kid' (key ID) header doesn't match \
                            any key in the provider's JWKS, or the JWT signature is invalid.";
    let signer = MlDsaSigner::ml_dsa_44();
    let keys = jwks(vec![signer.jwk()]);
    let token = signer.sign_claims(&fresh_claims());
    // The positive anchor: with redaction on, the token is still accepted.
    validate_redacting(
        token.clone(),
        provider(SignatureAlgorithm::MlDsa44, &keys),
        true,
    )
    .await?;

    let wrong_signature = {
        let (signing_input, signature) = token.rsplit_once('.').unwrap();
        let mut signature = unb64(signature);
        signature[0] ^= 1;
        format!("{signing_input}.{}", b64(signature))
    };
    let mut not_a_public_key = signer.jwk();
    not_a_public_key["pub"] = json!(b64(signer.public_key_spki()));
    let cases = [
        (
            "a provider for another algorithm",
            token.clone(),
            provider(SignatureAlgorithm::MlDsa65, &keys),
            "the token's 'alg' header is not 'ML-DSA-65'",
        ),
        (
            "no key with the kid",
            token.clone(),
            provider(SignatureAlgorithm::MlDsa44, &jwks(vec![])),
            "no ML-DSA-44 key in the provider's JWKS has the token's 'kid'",
        ),
        (
            "two keys with the kid",
            token.clone(),
            provider(
                SignatureAlgorithm::MlDsa44,
                &jwks(vec![signer.jwk(), signer.jwk()]),
            ),
            "more than one ML-DSA-44 key in the provider's JWKS has the token's 'kid'",
        ),
        (
            "a key that is not a public key",
            token.clone(),
            provider(SignatureAlgorithm::MlDsa44, &jwks(vec![not_a_public_key])),
            "the key's 'pub' is not a valid ML-DSA-44 public key",
        ),
        (
            "a key set that is not one",
            token.clone(),
            provider(SignatureAlgorithm::MlDsa44, b"[]"),
            "the JWKS is not a JSON object with a 'keys' array",
        ),
        (
            "a wrong signature",
            wrong_signature,
            provider(SignatureAlgorithm::MlDsa44, &keys),
            "the signature is invalid",
        ),
    ];
    for (case, token, provider, detail) in cases {
        let detailed = validate_redacting(token.clone(), provider.clone(), false)
            .await
            .expect_err(case);
        assert!(detailed.msg().contains(detail), "{case}: {detailed:#}");

        let redacted = validate_redacting(token, provider, true)
            .await
            .expect_err(case);
        assert!(redacted.is_unauthenticated(), "{case}: {redacted:#}");
        assert_eq!(redacted.msg(), REDACTED, "{case}");
    }

    // An ES256 provider answers a key it can't find with the same text.
    let es256 = Es256Signer::new();
    let redacted = validate_redacting(
        es256.sign_claims(&fresh_claims()),
        provider(SignatureAlgorithm::ES256, &jwks(vec![])),
        true,
    )
    .await
    .expect_err("an ES256 provider with no key");
    assert_eq!(redacted.msg(), REDACTED);
    Ok(())
}

/// An error about the token alone is kept where errors are redacted, so it
/// must be the same whatever the provider is set up with. Here the token's
/// header has no `kid`, or has a `crit` member, and its `alg` is ML-DSA-44.
///
/// If the token's `alg` were compared with the provider's first, the
/// ML-DSA-44 provider would give the error about the token and the other two
/// the redacted text, and that would show which parameter set a provider
/// uses.
#[tokio::test]
async fn an_error_about_the_token_alone_is_the_same_for_every_parameter_set() -> anyhow::Result<()>
{
    let signer = MlDsaSigner::ml_dsa_44();
    let keys = jwks(vec![signer.jwk()]);
    let payload = serde_json::to_vec(&fresh_claims())?;
    let mut critical = signer.header();
    critical["crit"] = json!(["exp"]);
    let cases = [
        (
            "no kid",
            signer.sign(&json!({ "alg": "ML-DSA-44", "typ": "JWT" }), &payload),
            "Could not verify token: the token's header has no 'kid' (key ID).",
        ),
        (
            "a crit member",
            signer.sign(&critical, &payload),
            "Could not verify token: the token's header has a 'crit' member, which is not \
             supported.",
        ),
    ];
    for (case, token, expected) in cases {
        for algorithm in [
            SignatureAlgorithm::MlDsa44,
            SignatureAlgorithm::MlDsa65,
            SignatureAlgorithm::MlDsa87,
        ] {
            for redact in [false, true] {
                let error = validate_redacting(token.clone(), provider(algorithm, &keys), redact)
                    .await
                    .expect_err(case);
                assert!(error.is_unauthenticated(), "{case}: {error:#}");
                assert_eq!(
                    error.msg(),
                    expected,
                    "{case}, at a provider for {}, redact: {redact}",
                    algorithm.as_str()
                );
            }
        }
    }
    Ok(())
}
