use async_trait::async_trait;
use common::types::{
    DeploymentType,
    ProjectId,
    TeamId,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IntegrationRuntimeJwtSubject {
    pub deployment_name: String,
    pub team_id: TeamId,
    pub project_id: ProjectId,
    pub deployment_type: DeploymentType,
}

#[async_trait]
pub trait IntegrationRuntimeJwtMinter: Send + Sync {
    async fn mint(
        &self,
        integration: &str,
        subject: IntegrationRuntimeJwtSubject,
    ) -> anyhow::Result<String>;
}
