//! An ML-DSA `customJwt` provider survives being stored in the `_auth` table.

use common::auth::{
    AuthInfo,
    SignatureAlgorithm,
};
use model::auth::types::AuthInfoPersisted;
use openidconnect::IssuerUrl;
use value::ConvexObject;

#[test]
fn an_ml_dsa_provider_round_trips_through_its_stored_row() -> anyhow::Result<()> {
    for algorithm in [
        SignatureAlgorithm::MlDsa44,
        SignatureAlgorithm::MlDsa65,
        SignatureAlgorithm::MlDsa87,
        SignatureAlgorithm::ES256,
    ] {
        let provider = AuthInfo::CustomJwt {
            application_id: Some("the-app".to_string()),
            issuer: IssuerUrl::new("https://issuer.example.com".to_string())?,
            jwks: "https://issuer.example.com/.well-known/jwks.json".to_string(),
            algorithm,
        };
        let row: ConvexObject = AuthInfoPersisted(provider.clone()).try_into()?;
        let AuthInfoPersisted(read) = row.try_into()?;
        assert_eq!(read, provider);
    }
    Ok(())
}
