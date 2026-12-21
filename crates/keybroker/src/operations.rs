use errors::ErrorMetadata;
use pb::convex_identity::DeploymentOperation as ProtoDeploymentOperation;
use serde::{
    Deserialize,
    Serialize,
};

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AllowedOps {
    All,
    Only(Vec<DeploymentOp>),
}

impl AllowedOps {
    pub fn allows(&self, operation: DeploymentOp) -> bool {
        match self {
            Self::All => true,
            Self::Only(ops) => ops.contains(&operation),
        }
    }

    pub fn from_legacy_ops(ops: Vec<DeploymentOp>) -> Self {
        if ops.is_empty() {
            Self::All
        } else {
            Self::Only(ops)
        }
    }

    pub fn as_legacy_ops(&self) -> &[DeploymentOp] {
        match self {
            Self::All => &[],
            // A nonempty list keeps legacy readers from granting every operation.
            Self::Only(ops) if ops.is_empty() => &[DeploymentOp::Unknown],
            Self::Only(ops) => ops,
        }
    }
}

/// Operations that a deployment identity is allowed to perform.
///
/// Serializes to PascalCase strings (e.g. `"ViewLogs"`) for the HTTP API.
/// The `Unknown` variant is a catch-all for forward compatibility: if the
/// producer sends a new operation that this consumer doesn't recognize,
/// it deserializes as `Unknown` rather than failing the entire response.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum DeploymentOp {
    Deploy,
    ViewEnvironmentVariables,
    WriteEnvironmentVariables,
    PauseDeployment,
    UnpauseDeployment,
    ViewLogs,
    ViewMetrics,
    ViewIntegrations,
    WriteIntegrations,
    ViewData,
    WriteData,
    ViewBackups,
    CreateBackups,
    DownloadBackups,
    DeleteBackups,
    ImportBackups,
    ActAsUser,
    RunInternalQueries,
    RunInternalMutations,
    RunInternalActions,
    RunTestQuery,
    ViewAuditLog,
    ViewUsageLimits,
    WriteUsageLimits,
    ViewUsage,
    UseAiGateway,
    ConfigurePeriodicBackups,
    DisablePeriodicBackups,
    CreateIntegrationIdentityToken,
    #[serde(other)]
    Unknown,
}

impl From<DeploymentOp> for ProtoDeploymentOperation {
    fn from(op: DeploymentOp) -> ProtoDeploymentOperation {
        match op {
            DeploymentOp::Deploy => ProtoDeploymentOperation::Deploy,
            DeploymentOp::ViewEnvironmentVariables => {
                ProtoDeploymentOperation::ViewEnvironmentVariables
            },
            DeploymentOp::WriteEnvironmentVariables => {
                ProtoDeploymentOperation::WriteEnvironmentVariables
            },
            DeploymentOp::PauseDeployment => ProtoDeploymentOperation::PauseDeployment,
            DeploymentOp::UnpauseDeployment => ProtoDeploymentOperation::UnpauseDeployment,
            DeploymentOp::ViewLogs => ProtoDeploymentOperation::ViewLogs,
            DeploymentOp::ViewMetrics => ProtoDeploymentOperation::ViewMetrics,
            DeploymentOp::ViewIntegrations => ProtoDeploymentOperation::ViewIntegrations,
            DeploymentOp::WriteIntegrations => ProtoDeploymentOperation::WriteIntegrations,
            DeploymentOp::ViewData => ProtoDeploymentOperation::ViewData,
            DeploymentOp::WriteData => ProtoDeploymentOperation::WriteData,
            DeploymentOp::ViewBackups => ProtoDeploymentOperation::ViewBackups,
            DeploymentOp::CreateBackups => ProtoDeploymentOperation::CreateBackups,
            DeploymentOp::DownloadBackups => ProtoDeploymentOperation::DownloadBackups,
            DeploymentOp::DeleteBackups => ProtoDeploymentOperation::DeleteBackups,
            DeploymentOp::ImportBackups => ProtoDeploymentOperation::ImportBackups,
            DeploymentOp::ActAsUser => ProtoDeploymentOperation::ActAsUser,
            DeploymentOp::RunInternalQueries => ProtoDeploymentOperation::RunInternalQueries,
            DeploymentOp::RunInternalMutations => ProtoDeploymentOperation::RunInternalMutations,
            DeploymentOp::RunInternalActions => ProtoDeploymentOperation::RunInternalActions,
            DeploymentOp::RunTestQuery => ProtoDeploymentOperation::RunTestQuery,
            DeploymentOp::ViewAuditLog => ProtoDeploymentOperation::ViewAuditLog,
            DeploymentOp::ViewUsageLimits => ProtoDeploymentOperation::ViewUsageLimits,
            DeploymentOp::WriteUsageLimits => ProtoDeploymentOperation::WriteUsageLimits,
            DeploymentOp::ViewUsage => ProtoDeploymentOperation::ViewUsage,
            DeploymentOp::UseAiGateway => ProtoDeploymentOperation::UseAiGateway,
            DeploymentOp::ConfigurePeriodicBackups => {
                ProtoDeploymentOperation::ConfigurePeriodicBackups
            },
            DeploymentOp::DisablePeriodicBackups => {
                ProtoDeploymentOperation::DisablePeriodicBackups
            },
            DeploymentOp::CreateIntegrationIdentityToken => {
                ProtoDeploymentOperation::CreateIntegrationIdentityToken
            },
            DeploymentOp::Unknown => ProtoDeploymentOperation::Unspecified,
        }
    }
}

impl From<ProtoDeploymentOperation> for DeploymentOp {
    fn from(proto_op: ProtoDeploymentOperation) -> Self {
        match proto_op {
            ProtoDeploymentOperation::Unspecified => Self::Unknown,
            ProtoDeploymentOperation::Deploy => Self::Deploy,
            ProtoDeploymentOperation::ViewEnvironmentVariables => Self::ViewEnvironmentVariables,
            ProtoDeploymentOperation::WriteEnvironmentVariables => Self::WriteEnvironmentVariables,
            ProtoDeploymentOperation::PauseDeployment => Self::PauseDeployment,
            ProtoDeploymentOperation::UnpauseDeployment => Self::UnpauseDeployment,
            ProtoDeploymentOperation::ViewLogs => Self::ViewLogs,
            ProtoDeploymentOperation::ViewMetrics => Self::ViewMetrics,
            ProtoDeploymentOperation::ViewIntegrations => Self::ViewIntegrations,
            ProtoDeploymentOperation::WriteIntegrations => Self::WriteIntegrations,
            ProtoDeploymentOperation::ViewData => Self::ViewData,
            ProtoDeploymentOperation::WriteData => Self::WriteData,
            ProtoDeploymentOperation::ViewBackups => Self::ViewBackups,
            ProtoDeploymentOperation::CreateBackups => Self::CreateBackups,
            ProtoDeploymentOperation::DownloadBackups => Self::DownloadBackups,
            ProtoDeploymentOperation::DeleteBackups => Self::DeleteBackups,
            ProtoDeploymentOperation::ImportBackups => Self::ImportBackups,
            ProtoDeploymentOperation::ActAsUser => Self::ActAsUser,
            ProtoDeploymentOperation::RunInternalQueries => Self::RunInternalQueries,
            ProtoDeploymentOperation::RunInternalMutations => Self::RunInternalMutations,
            ProtoDeploymentOperation::RunInternalActions => Self::RunInternalActions,
            ProtoDeploymentOperation::RunTestQuery => Self::RunTestQuery,
            ProtoDeploymentOperation::ViewAuditLog => Self::ViewAuditLog,
            ProtoDeploymentOperation::ViewUsageLimits => Self::ViewUsageLimits,
            ProtoDeploymentOperation::WriteUsageLimits => Self::WriteUsageLimits,
            ProtoDeploymentOperation::ViewUsage => Self::ViewUsage,
            ProtoDeploymentOperation::UseAiGateway => Self::UseAiGateway,
            ProtoDeploymentOperation::ConfigurePeriodicBackups => Self::ConfigurePeriodicBackups,
            ProtoDeploymentOperation::DisablePeriodicBackups => Self::DisablePeriodicBackups,
            ProtoDeploymentOperation::CreateIntegrationIdentityToken => {
                Self::CreateIntegrationIdentityToken
            },
        }
    }
}

pub fn legacy_admin_key_disabled_error() -> ErrorMetadata {
    ErrorMetadata::unauthenticated(
        "LegacyAdminKeyDisabled",
        "This admin key is a legacy admin key, which this deployment's team has disabled. \
         Generate a deploy key in the deployment's settings in the Convex dashboard and use it \
         instead.",
    )
}

pub fn legacy_admin_key_obsolete_error() -> ErrorMetadata {
    ErrorMetadata::unauthenticated(
        "LegacyAdminKeyObsolete",
        "Legacy admin keys are no longer supported. Use a deploy key from the Convex dashboard \
         instead.",
    )
}

pub fn bad_admin_key_error(instance_name: Option<String>) -> ErrorMetadata {
    let msg = match instance_name {
        Some(name) => format!(
            "The provided deploy key was invalid for deployment '{name}'. Double check that the \
             environment this key was generated for matches the desired deployment."
        ),
        None => "The provided deploy key was invalid for this deployment. Double check that the \
                 environment this key was generated for matches the desired deployment."
            .to_string(),
    };
    ErrorMetadata::forbidden("BadDeployKey", msg)
}

pub fn read_only_operations() -> Vec<DeploymentOp> {
    vec![
        DeploymentOp::ViewEnvironmentVariables,
        DeploymentOp::ViewLogs,
        DeploymentOp::ViewMetrics,
        DeploymentOp::ViewIntegrations,
        DeploymentOp::ViewData,
        DeploymentOp::ViewBackups,
        DeploymentOp::DownloadBackups,
        DeploymentOp::RunInternalQueries,
        DeploymentOp::RunTestQuery,
        DeploymentOp::ViewAuditLog,
        DeploymentOp::ViewUsageLimits,
        DeploymentOp::ViewUsage,
    ]
}

pub fn operations_for_deploy_key(is_read_only: bool) -> AllowedOps {
    if is_read_only {
        AllowedOps::Only(read_only_operations())
    } else {
        AllowedOps::All
    }
}
