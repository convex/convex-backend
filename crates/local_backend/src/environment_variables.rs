use application::{
    EnvVarChange,
    EnvVarChangeOutcome,
    EnvVarState,
    SecretValueComparison,
};
use axum::{
    extract::{
        FromRef,
        State,
    },
    response::IntoResponse,
};
use common::{
    http::{
        extract::{
            Json,
            MtState,
        },
        ExtractRequestMetadata,
        HttpResponseError,
    },
    types::MemberId,
};
use errors::ErrorMetadata;
use http::StatusCode;
use model::environment_variables::{
    types::{
        EnvVarName,
        EnvVarValue,
        EnvVarVisibility,
        EnvironmentVariable,
        SECRET_ENV_VAR_PLACEHOLDER,
    },
    EnvironmentVariablesModel,
};
use roles::RequireDeploymentOp;
use serde::{
    Deserialize,
    Serialize,
};
use utoipa::ToSchema;
use utoipa_axum::router::OpenApiRouter;

use crate::{
    authentication::ExtractIdentity,
    LocalAppState,
};

/// One change of `PATCH /environment_variables`.
#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EnvVarChangeRequest {
    name: String,
    value: Option<String>, // None → delete existing
    /// Whether the variable is a secret: functions can read it, but the
    /// dashboard, the CLI and this API can only overwrite or delete it.
    /// When omitted, a variable that is already a secret or a config keeps
    /// its visibility. A new variable, or one whose visibility is
    /// undecided, gets the visibility that its name and value leave no
    /// doubt about, and is otherwise left undecided: readable like a config
    /// until a later update decides.
    #[serde(default)]
    secret: Option<bool>,
}

impl EnvVarChangeRequest {
    pub async fn into_env_var_changes(self) -> anyhow::Result<Vec<EnvVarChange>> {
        match self {
            EnvVarChangeRequest {
                name,
                value: Some(value),
                secret,
            } => {
                let variable = validate_env_var(&name, &value)?;
                let visibility = secret.map(|secret| match secret {
                    true => EnvVarVisibility::Secret,
                    false => EnvVarVisibility::Config,
                });
                Ok(vec![EnvVarChange::Set {
                    variable,
                    visibility,
                }])
            },
            EnvVarChangeRequest {
                name,
                value: None,
                secret,
            } => {
                anyhow::ensure!(
                    secret.is_none(),
                    ErrorMetadata::bad_request(
                        "SecretWithoutValue",
                        format!(
                            "`secret` was given for {name} without a value. To change whether a \
                             variable is a secret, set its value in the same change."
                        ),
                    )
                );
                let name = name.parse()?;
                Ok(vec![EnvVarChange::Unset(name)])
            },
        }
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEnvVarRequest {
    name: String,
    value: Option<String>, // None → delete existing
    // The same as `EnvVarChangeRequest::secret`. Left out of the OpenAPI spec,
    // which the docs publish for this endpoint, until secrets are released.
    #[serde(default)]
    #[schema(ignore)]
    secret: Option<bool>,
}

impl From<UpdateEnvVarRequest> for EnvVarChangeRequest {
    fn from(
        UpdateEnvVarRequest {
            name,
            value,
            secret,
        }: UpdateEnvVarRequest,
    ) -> Self {
        Self {
            name,
            value,
            secret,
        }
    }
}

#[derive(Deserialize, ToSchema)]
pub struct UpdateEnvVarsRequest {
    /// The changes to apply, unsets first. A request may set a variable
    /// only once, but may unset and set the same variable, as in swapping
    /// two variables' names.
    changes: Vec<UpdateEnvVarRequest>,
    // Only the system identity uses the member override, so it should be
    // excluded from the public API schema.
    #[serde(default)]
    #[schema(ignore)]
    member_id: Option<MemberId>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateEnvVarsDryRunRequest {
    changes: Vec<UpdateEnvVarRequest>,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatchEnvVarsRequest {
    /// The changes to apply, unsets first. A request may set a variable
    /// only once, but may unset and set the same variable, as in swapping
    /// two variables' names.
    changes: Vec<EnvVarChangeRequest>,
    /// Report what the changes would do without applying them. A dry run
    /// never compares a new value with a secret's, so it reports
    /// `valueChanged` as null for a variable that is a secret.
    #[serde(default)]
    dry_run: bool,
}

impl PatchEnvVarsRequest {
    pub fn dry_run(&self) -> bool {
        self.dry_run
    }
}

/// A variable as it is before or after a change.
#[derive(Serialize, Deserialize, ToSchema)]
pub struct EnvVarStateResponse {
    /// Whether the variable is a secret: its value can be overwritten or
    /// deleted, but not read back. Null while that is undecided; the value
    /// is then readable.
    // Left out of the OpenAPI spec until secrets are released.
    #[schema(ignore)]
    secret: Option<bool>,
    /// True when the deployment chose `secret` from the variable's value
    /// because the change didn't specify it.
    // Left out of the OpenAPI spec until secrets are released.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[schema(ignore)]
    detected: bool,
}

impl EnvVarStateResponse {
    fn new(state: EnvVarState, detected: bool) -> Self {
        Self {
            secret: state.visibility.map(is_secret),
            detected,
        }
    }
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEnvVarResponse {
    name: String,
    /// The variable before the update. Null when it didn't exist.
    #[schema(required = true)]
    before: Option<EnvVarStateResponse>,
    /// The variable after the update. Null when it doesn't exist.
    #[schema(required = true)]
    after: Option<EnvVarStateResponse>,
    /// Whether the variable's value differs from before: true when the update
    /// created the variable, deleted it or set a different value. A change of
    /// visibility alone leaves it false. Null when the server doesn't say: a
    /// dry run never compares a new value with a secret's.
    #[schema(required = true)]
    value_changed: Option<bool>,
    /// True when the deployment chose `secret` from the variable's value
    /// because the change didn't specify it.
    // Left out of the OpenAPI spec until secrets are released.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[schema(ignore)]
    detected: bool,
}

impl From<EnvVarChangeOutcome> for UpdateEnvVarResponse {
    fn from(outcome: EnvVarChangeOutcome) -> Self {
        Self {
            name: outcome.name.to_string(),
            before: outcome
                .before
                .map(|state| EnvVarStateResponse::new(state, false)),
            after: outcome
                .after
                .map(|state| EnvVarStateResponse::new(state, outcome.detected)),
            value_changed: outcome.value_changed,
            detected: outcome.detected,
        }
    }
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct UpdateEnvVarsResponse {
    /// What the changes did, or would do in a dry run, one entry per variable
    /// they name: an unset and a set of the same variable are reported
    /// together, comparing the variable before the first with the variable
    /// after the last.
    changes: Vec<UpdateEnvVarResponse>,
}

fn is_secret(visibility: EnvVarVisibility) -> bool {
    match visibility {
        EnvVarVisibility::Secret => true,
        EnvVarVisibility::Config => false,
    }
}

/// Update environment variables
///
/// Update one or many environment variables in a deployment.
/// This will invalidate all subscriptions, since environment variables
/// are accessible in queries but are not part of the cache key of a query
/// result.
#[utoipa::path(
    post,
    path = "/update_environment_variables",
    tag = "Environment Variables",
    request_body = UpdateEnvVarsRequest,
    responses((status = 200, body = UpdateEnvVarsResponse)),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn update_environment_variables(
    State(st): State<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(UpdateEnvVarsRequest { changes, member_id }): Json<UpdateEnvVarsRequest>,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::WriteEnvironmentVariables)?;
    if member_id.is_some() && !identity.is_system() {
        return Err(anyhow::anyhow!(ErrorMetadata::forbidden(
            "MemberIdOverrideRequiresSystemIdentity",
            "Only system identities can override the audit log member ID.",
        ))
        .into());
    }

    let mut tx = st.application.begin(identity).await?;
    let update = st
        .application
        .update_environment_variables(
            &mut tx,
            into_env_var_changes(changes).await?,
            SecretValueComparison::Compare,
        )
        .await?;
    let response = UpdateEnvVarsResponse {
        changes: update.outcomes.into_iter().map(Into::into).collect(),
    };

    st.application
        .commit_with_audit_log_events_with_member_override(
            tx,
            update.audit_events,
            member_id,
            request_metadata,
            "update_env_vars",
        )
        .await?;

    Ok(Json(response))
}

#[derive(Deserialize)]
pub struct LegacyUpdateEnvVarRequest {
    name: String,
    value: Option<String>,
}

#[derive(Deserialize)]
pub struct LegacyUpdateEnvVarsRequest {
    changes: Vec<LegacyUpdateEnvVarRequest>,
    #[serde(default)]
    member_id: Option<MemberId>,
}

/// `POST /api/update_environment_variables`, which the CLIs and dashboards
/// released before secrets existed call. Its request and its empty reply are
/// frozen: newer clients use `POST /api/v1/update_environment_variables`.
///
/// Those CLIs are served [`SECRET_ENV_VAR_PLACEHOLDER`] in place of a
/// secret's value and may send it back, for instance when the output of
/// `env list` is applied to another deployment, so that value is rejected.
pub async fn legacy_update_environment_variables(
    state: State<LocalAppState>,
    identity: ExtractIdentity,
    request_metadata: ExtractRequestMetadata,
    Json(LegacyUpdateEnvVarsRequest { changes, member_id }): Json<LegacyUpdateEnvVarsRequest>,
) -> Result<impl IntoResponse, HttpResponseError> {
    if let Some(change) = changes
        .iter()
        .find(|change| change.value.as_deref() == Some(SECRET_ENV_VAR_PLACEHOLDER))
    {
        return Err(anyhow::anyhow!(ErrorMetadata::bad_request(
            "EnvironmentVariableValueIsPlaceholder",
            format!(
                "{SECRET_ENV_VAR_PLACEHOLDER} stands for the hidden value of a secret, so {} \
                 can't be set to it. Provide the real value.",
                change.name
            ),
        ))
        .into());
    }
    let changes = changes
        .into_iter()
        .map(
            |LegacyUpdateEnvVarRequest { name, value }| UpdateEnvVarRequest {
                name,
                value,
                secret: None,
            },
        )
        .collect();
    update_environment_variables(
        state,
        identity,
        request_metadata,
        Json(UpdateEnvVarsRequest { changes, member_id }),
    )
    .await?;
    Ok(StatusCode::OK)
}

async fn into_env_var_changes(
    changes: Vec<impl Into<EnvVarChangeRequest>>,
) -> anyhow::Result<Vec<EnvVarChange>> {
    let mut env_var_changes = vec![];
    for change in changes {
        env_var_changes.extend(change.into().into_env_var_changes().await?);
    }
    env_var_changes.sort();
    Ok(env_var_changes)
}

/// Dry run of an update of environment variables
///
/// Report what `POST /update_environment_variables` would do with the same
/// changes, without applying them.
#[utoipa::path(
    post,
    path = "/update_environment_variables_dry_run",
    // `alpha` leaves it out of the published docs (prepare-openapi-specs.js).
    tags = ["Environment Variables", "alpha"],
    request_body = UpdateEnvVarsDryRunRequest,
    responses((status = 200, body = UpdateEnvVarsResponse)),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn update_environment_variables_dry_run(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Json(UpdateEnvVarsDryRunRequest { changes }): Json<UpdateEnvVarsDryRunRequest>,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::WriteEnvironmentVariables)?;
    // The transaction is dropped without being committed.
    let mut tx = st.application.begin(identity).await?;
    let update = st
        .application
        .update_environment_variables(
            &mut tx,
            into_env_var_changes(changes).await?,
            SecretValueComparison::Skip,
        )
        .await?;
    Ok(Json(UpdateEnvVarsResponse {
        changes: update.outcomes.into_iter().map(Into::into).collect(),
    }))
}

/// Update environment variables
///
/// Set or unset one or many environment variables in a deployment, and report
/// what each change did. With `dryRun`, report what the changes would do
/// without applying them.
///
/// Applying changes invalidates all subscriptions, since environment variables
/// are accessible in queries but are not part of the cache key of a query
/// result.
#[utoipa::path(
    patch,
    path = "/environment_variables",
    // `alpha` leaves it out of the published docs (prepare-openapi-specs.js).
    tags = ["Environment Variables", "alpha"],
    request_body = PatchEnvVarsRequest,
    responses((status = 200, body = UpdateEnvVarsResponse)),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn patch_environment_variables(
    State(st): State<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(PatchEnvVarsRequest { changes, dry_run }): Json<PatchEnvVarsRequest>,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::WriteEnvironmentVariables)?;
    let mut tx = st.application.begin(identity).await?;
    let update = st
        .application
        .update_environment_variables(
            &mut tx,
            into_env_var_changes(changes).await?,
            if dry_run {
                SecretValueComparison::Skip
            } else {
                SecretValueComparison::Compare
            },
        )
        .await?;
    let response = UpdateEnvVarsResponse {
        changes: update.outcomes.into_iter().map(Into::into).collect(),
    };
    // A dry run drops the transaction without committing it.
    if !dry_run {
        st.application
            .commit_with_audit_log_events(
                tx,
                update.audit_events,
                request_metadata,
                "patch_env_vars",
            )
            .await?;
    }
    Ok(Json(response))
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListEnvVarsResponse {
    /// The value of every environment variable that isn't a secret, by
    /// name.
    environment_variables: std::collections::BTreeMap<String, String>,
}

/// List environment variables
///
/// Get the environment variables in a deployment that aren't secrets.
#[utoipa::path(
    get,
    path = "/list_environment_variables",
    tag = "Environment Variables",
    responses(
        (status = 200, body = ListEnvVarsResponse)
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn list_environment_variables(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::ViewEnvironmentVariables)?;

    let mut tx = st.application.begin(identity).await?;
    let env_vars = EnvironmentVariablesModel::new(&mut tx)
        .get_all_non_secret()
        .await?;

    let environment_variables = env_vars
        .into_iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();

    Ok(Json(ListEnvVarsResponse {
        environment_variables,
    }))
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EnvVarResponse {
    name: String,
    /// Null for a secret: its value can't be read.
    value: Option<String>,
    /// Whether the variable is a secret: functions can read it, but the
    /// dashboard, the CLI and this API can only overwrite or delete it.
    /// Null while that is undecided; the value is readable until then.
    secret: Option<bool>,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListAllEnvVarsResponse {
    /// Every environment variable in the deployment, sorted by name.
    items: Vec<EnvVarResponse>,
}

/// List environment variables
///
/// Get all environment variables in a deployment, secrets included.
/// Secrets are listed without their value.
#[utoipa::path(
    get,
    path = "/environment_variables",
    // `alpha` leaves it out of the published docs (prepare-openapi-specs.js).
    tags = ["Environment Variables", "alpha"],
    responses(
        (status = 200, body = ListAllEnvVarsResponse)
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn list_all_environment_variables(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::ViewEnvironmentVariables)?;

    let mut tx = st.application.begin(identity).await?;
    let items = EnvironmentVariablesModel::new(&mut tx)
        .get_all_persisted()
        .await?
        .into_iter()
        .map(|(name, env_var)| EnvVarResponse {
            name: name.to_string(),
            value: (!env_var.is_secret()).then(|| env_var.variable.value().to_string()),
            secret: env_var.visibility.map(is_secret),
        })
        .collect();

    Ok(Json(ListAllEnvVarsResponse { items }))
}

fn validate_env_var(name: &String, value: &String) -> anyhow::Result<EnvironmentVariable> {
    let name: EnvVarName = name.parse()?;
    let value: EnvVarValue = value.parse()?;
    Ok(EnvironmentVariable::new(name, value))
}

pub fn platform_router<S>() -> OpenApiRouter<S>
where
    LocalAppState: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    OpenApiRouter::new()
        .routes(utoipa_axum::routes!(
            update_environment_variables,
            list_environment_variables
        ))
        .routes(utoipa_axum::routes!(
            list_all_environment_variables,
            patch_environment_variables
        ))
        .routes(utoipa_axum::routes!(update_environment_variables_dry_run))
}
