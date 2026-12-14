//! Prototype: SQL analytics over a deployment's S3 export.

use common::{
    components::ComponentId,
    knobs::ANALYTICS_EXPORT_AWS_ACCOUNTS,
    runtime::Runtime,
};
use errors::ErrorMetadata;
use keybroker::Identity;
use model::integrations::{
    types::{
        IntegrationConfig,
        IntegrationType,
    },
    IntegrationsModel,
};
use serde_json::{
    json,
    Value as JsonValue,
};
use streaming_export::managed::{
    AnalyticsResult,
    AnalyticsTable,
    ByoAwsCredentials,
    SyncDestination,
};

use crate::application_function_runner::ApplicationFunctionRunner;

/// The JSON an action gets back from `ctx.analytics.query`.
pub(crate) fn analytics_result_json(result: AnalyticsResult) -> JsonValue {
    let columns: Vec<_> = result
        .columns
        .into_iter()
        .map(|(name, r#type)| json!({ "name": name, "type": r#type }))
        .collect();
    json!({
        "columns": columns,
        "rows": result.rows,
        "stats": {
            "elapsedMs": result.elapsed_ms,
            "bytesScanned": result.bytes_scanned,
        },
    })
}

impl<RT: Runtime> ApplicationFunctionRunner<RT> {
    /// Runs one read-only query over the deployment's tables. The caller
    /// decides who may ask; an action is the developer's own code.
    ///
    /// The tables are those of the deployment's S3 export, and the export
    /// must write to an AWS account in `ANALYTICS_EXPORT_AWS_ACCOUNTS`.
    pub async fn query_analytics(
        &self,
        sql: String,
        parameters: Option<String>,
        timeout_ms: Option<u64>,
    ) -> anyhow::Result<AnalyticsResult> {
        let mut tx = self.database.begin(Identity::system()).await?;
        let export = IntegrationsModel::new(&mut tx)
            .get_by_provider(IntegrationType::S3Export)
            .await?;
        let config = match export.as_ref().map(|export| &export.config) {
            Some(IntegrationConfig::S3Export(config))
                if !config.credentials.role_arn.is_empty() =>
            {
                config
            },
            _ => anyhow::bail!(ErrorMetadata::bad_request(
                "AnalyticsNeedsExport",
                "Analytics reads this deployment's S3 export. Set one up under Integrations.",
            )),
        };
        // `arn:aws:iam::<account>:role/...`
        let account = config.credentials.role_arn.split(':').nth(4);
        anyhow::ensure!(
            account.is_some_and(|account| ANALYTICS_EXPORT_AWS_ACCOUNTS.contains(account)),
            ErrorMetadata::bad_request(
                "AnalyticsNotEnabled",
                "Analytics is not enabled for this deployment",
            )
        );
        let destination = SyncDestination::ByoAwsBucket {
            bucket: config.bucket.clone(),
            region: config.region.clone(),
            prefix: config.prefix.clone(),
            endpoint_url: None,
            credentials: ByoAwsCredentials {
                role_arn: config.credentials.role_arn.clone(),
                external_id: config.credentials.external_id.clone(),
            },
        };
        // The table list is rebuilt and sent with every query. Porter names
        // each table's view from its tablet, so it never reads the export's
        // state; a table that is not exported yet fails the query. For a
        // deployment with thousands of tables this is a few hundred kilobytes
        // per request, which could be cached later.
        let mapping = tx.table_mapping().clone();
        let mut tables = vec![];
        for (tablet, namespace, _, name) in mapping.iter_active_user_tables() {
            if let Some(component) = tx.get_component_path(ComponentId::from(namespace)) {
                tables.push(AnalyticsTable {
                    component: String::from(component),
                    name: name.to_string(),
                    tablet,
                });
            }
        }
        // The query can run for minutes; don't hold the snapshot that long.
        drop(tx);
        self.export_provider
            .analytics_query(
                &self.runtime,
                &self.deployment.name,
                destination,
                tables,
                sql,
                parameters,
                timeout_ms,
            )
            .await
    }
}
