use std::sync::Arc;
use anyhow::Context;
use common::{
    runtime::Runtime,
    types::{
        DeploymentCredential,
        RawDeploymentCredential,
    },
};
use errors::ErrorMetadata;
use keybroker::{
    legacy_admin_key_obsolete_error,
    AdminIdentityPrincipal,
    Identity,
    KeyBroker,
    UNATTRIBUTED_ADMIN_KEY_MEMBER_ID,
};
use crate::{
    access_token_auth::AccessTokenAuth,
    metrics::{
        log_deploy_key_use,
        DeployKeyType,
    },
};

pub struct ApplicationAuth<RT: Runtime> {
    key_broker: KeyBroker,
    access_token_auth: Arc<dyn AccessTokenAuth>,
    rt: RT,

}

// Encapsulates auth logic supporting both legacy Deploy Keys and new Convex
// Access tokens
impl<RT: Runtime> ApplicationAuth<RT> {
    pub fn new(key_broker: KeyBroker, access_token_auth: Arc<dyn AccessTokenAuth>, rt: RT) -> Self {
        Self {
            key_broker,
            access_token_auth,
            rt,
        }
    }

    pub async fn check_key(&self, credential: RawDeploymentCredential) -> anyhow::Result<Identity> {
        let credential = self.key_broker.classify_deployment_credential(credential);
        let now = self.rt.system_time();
        tracing::debug!("Checking admin_key/access token at {now:?}");

        let (result, is_legacy_admin_key) = match &credential {
            DeploymentCredential::LegacyAdminKey(key) => (
                self.key_broker
                    .check_legacy_admin_key(key, self.rt.system_time()),
                true,
            ),
            DeploymentCredential::SystemKey(key) => (
                self.key_broker.check_system_key(key, self.rt.system_time()),
                false,
            ),
            DeploymentCredential::AccessToken(_) | DeploymentCredential::DeployKey(_) => {
                log_deploy_key_use(DeployKeyType::AccessToken);
                return self.access_token_auth.is_authorized(&credential).await;
            },
        };
        let result = result.context(ErrorMetadata::unauthenticated(
            "BadAdminKey",
            "The provided admin key was invalid for this instance",
        ));
        match &result {
            Ok(Identity::DeploymentAdmin(_)) => {
                log_deploy_key_use(DeployKeyType::Legacy);
            },
            Ok(Identity::System(_)) => {
                log_deploy_key_use(DeployKeyType::System);
            },
            _ => {
                log_deploy_key_use(DeployKeyType::Unknown);
            },
        }
        if is_legacy_admin_key
            && !self.access_token_auth.accepts_member_legacy_admin_keys()
            && let Ok(Identity::DeploymentAdmin(identity)) = &result
            && let AdminIdentityPrincipal::Member(member_id) = identity.principal()
            && *member_id != UNATTRIBUTED_ADMIN_KEY_MEMBER_ID
        {
            anyhow::bail!(legacy_admin_key_obsolete_error());
        }
        result
    }

}
