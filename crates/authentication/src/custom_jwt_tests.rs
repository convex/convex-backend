//! `customJwt` providers verified against fixed fixtures: each token was signed
//! once with a throwaway key that was then discarded, and only the public JWKS
//! is kept. Every token has `iat` 1700000000 and `exp` 1700003600, so tests
//! validate at a time inside that window.

use std::time::{
    Duration,
    SystemTime,
};

use common::auth::{
    AuthInfo,
    SignatureAlgorithm,
};
use keybroker::UserIdentity;
use oauth2::{
    HttpRequest,
    HttpResponse,
};

use crate::{
    validate_id_token,
    AuthIdToken,
};

const ISSUER: &str = "https://issuer.example.com";
const AUDIENCE: &str = "test-audience";

/// An RS256 token signed with a 3072-bit RSA key. The `RS256` name fixes the
/// padding and hash, not the key size.
const RSA_3072_JWKS: &str = r#"{"keys":[{"kty":"RSA","n":"s5MYlBpmvJeQXlfkSdbiJ9ABh8cqM0yImFoDuH6x8DQbcQ3PgBUaMQN8d4YGbz5aP7gBJbSs99i04IzjBt3RvzZq24HYNp9sW0hldo1Y6ub8moxyrqCvvc5hh4ouucTcOAfsIe0lRNkHCDOPPmFyI9JuLCxAXvdL9TunTVtcXnjselEmQTH0GGyKFn0r5mCcskMWWct0RrUecxMf-JHYLQsxawA0mraAE77MhZlTDN1UytWvWa-erJ9YR1yibcsSYlkEazhV8bS7ltXSSocTJnkUBAjyFi1vyr1TRGVuQHTVy3ng-8vCpAL2UXDcg01JmlkC_s0P8zY_zrnI5ru_KINS3rMw-7cRUDm-RC4VKKPNA6wFWK-T8oGMOM16EMQJdmuYUNlYeu80wB7JBhah6dbyDlVOROTCl5-PvHu1B7R3toBsi4XPwnbNGGrTV3ucql7i-eml3DIYc-hH0dmY76HNWPKTPKUQCr-RwC-2_JNguYUZU8LLnEqHa8P3CwuL","e":"AQAB","alg":"RS256","use":"sig","kid":"rsa-3072"}]}"#;
const RSA_3072_TOKEN: &str = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6InJzYS0zMDcyIn0.eyJpc3MiOiJodHRwczovL2lzc3Vlci5leGFtcGxlLmNvbSIsImF1ZCI6InRlc3QtYXVkaWVuY2UiLCJzdWIiOiJ1c2VyfDEyMyIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxNzAwMDAzNjAwfQ.EgPUZlSEphhmkptEYnzSvmsQEigHrhOsEN22DrDJ0l9F983s5sWzt9mpmkuHZBY8SgJ2-J7TbQ-D4HG8c62YvCDulgixqfkrofTX5VDzVhQV4EMOXFecVxIiqpQ5bu65bdQR6Uoygp-GlxNZwLM3ftPtr83APnQhGW55-IbcCSRYD6VHdInFn-_JYhl_N_KJpvMd_pQVOcB_4jCD2n4P6j9rGrzBpWblOmPSnwjehzkv-O0yYG8HArFjW18vrhVE30lNV3-ZAYsBPtkxDb0OeAcgpdXJIavoJxADtiC_ZjCYETGkpRZkg2tgwKrzkXu-LjM-SBVuyuVhKSQxFRCxHUlrGzV3n5OTIrVMz2eU9s5BUa7IDleYjQbF02ZGbV6SxDAQq5y8eeCWSkPEXlirb7XzsC7lqg5X7-_uresc0p_o9Q16My98eJphGOhtJbmRyVLEf52G3S4SEWBLCrAJsrdz_RDJC8Xvbqpoeai80q0mtMn0Ztu3aj6nvLKa26px";

async fn validate(
    token: &str,
    jwks: &'static str,
    algorithm: SignatureAlgorithm,
) -> anyhow::Result<UserIdentity> {
    validate_id_token(
        AuthIdToken(token.to_string()),
        move |request: HttpRequest| async move {
            assert!(request.uri().path().ends_with("/.well-known/jwks.json"));
            Ok::<HttpResponse, std::io::Error>(
                http::Response::builder()
                    .status(http::StatusCode::OK)
                    .header(http::header::CONTENT_TYPE, "application/json")
                    .body(jwks.as_bytes().to_vec())
                    .expect("valid response"),
            )
        },
        vec![AuthInfo::CustomJwt {
            application_id: Some(AUDIENCE.to_string()),
            issuer: openidconnect::IssuerUrl::new(ISSUER.to_string())?,
            jwks: format!("{ISSUER}/.well-known/jwks.json"),
            algorithm,
        }],
        SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_060),
        false,
    )
    .await
}

#[tokio::test]
async fn test_rs256_accepts_3072_bit_key() -> anyhow::Result<()> {
    let identity = validate(RSA_3072_TOKEN, RSA_3072_JWKS, SignatureAlgorithm::RS256).await?;
    assert_eq!(identity.issuer, ISSUER);
    assert_eq!(identity.subject, "user|123");
    Ok(())
}
