//! `AuthInfoModel::put` is the one place a deployment's providers are stored,
//! so it is where an ML-DSA algorithm the deployment doesn't use yet is
//! refused. This goes through `put` and reads the `CUSTOM_JWT_ML_DSA` knob the
//! way the backend does: nothing here sets it.
//!
//! The database is opened the way the local backend opens one, on SQLite in a
//! temporary directory.

use std::sync::Arc;

use common::{
    auth::{
        AuthInfo,
        SignatureAlgorithm,
    },
    knobs::{
        CUSTOM_JWT_ML_DSA,
        DOCUMENT_RETENTION_RATE_LIMIT,
        INDEX_CACHE_SIZE,
    },
    persistence::Persistence,
    runtime::new_rate_limiter,
    shutdown::ShutdownSignal,
};
use database::{
    Database,
    SystemMetadataModel,
};
use errors::ErrorMetadataAnyhowExt;
use governor::Quota;
use indexing::index_cache::IndexCache;
use keybroker::Identity;
use model::{
    auth::{
        types::AuthInfoPersisted,
        AuthInfoModel,
        AUTH_TABLE,
    },
    initialize_application_system_tables,
    virtual_system_mapping,
};
use openidconnect::IssuerUrl;
use runtime::prod::ProdRuntime;
use search::searcher::InProcessSearcher;
use sqlite::SqlitePersistence;

fn custom_jwt(algorithm: SignatureAlgorithm, issuer: &str) -> AuthInfo {
    AuthInfo::CustomJwt {
        application_id: Some("the-app".to_string()),
        issuer: IssuerUrl::new(issuer.to_string()).unwrap(),
        jwks: format!("{issuer}/.well-known/jwks.json"),
        algorithm,
    }
}

async fn new_database(
    runtime: ProdRuntime,
    directory: &tempfile::TempDir,
) -> anyhow::Result<Database<ProdRuntime>> {
    let path = directory.path().join("test.sqlite3");
    let persistence: Arc<dyn Persistence> = Arc::new(SqlitePersistence::new(
        path.to_str().expect("a UTF-8 temporary path"),
    )?);
    let (deleted_tablet_sender, _deleted_tablet_receiver) = tokio::sync::mpsc::channel(100);
    let database = Database::load(
        persistence,
        runtime.clone(),
        Arc::new(InProcessSearcher::new(runtime.clone())?),
        ShutdownSignal::panic(),
        virtual_system_mapping().clone(),
        IndexCache::new(*INDEX_CACHE_SIZE).new_handle(),
        Arc::new(new_rate_limiter(
            runtime,
            Quota::per_second(*DOCUMENT_RETENTION_RATE_LIMIT),
        )),
        deleted_tablet_sender,
        "test".to_string(),
    )
    .await?;
    initialize_application_system_tables(&database).await?;
    Ok(database)
}

async fn stored_providers(database: &Database<ProdRuntime>) -> anyhow::Result<Vec<AuthInfo>> {
    let mut tx = database.begin(Identity::system()).await?;
    let mut providers: Vec<AuthInfo> = AuthInfoModel::new(&mut tx)
        .get()
        .await?
        .into_iter()
        .map(|provider| provider.into_value())
        .collect();
    providers.sort();
    Ok(providers)
}

/// Tries to store `providers`, and commits when `put` accepts them.
async fn put(database: &Database<ProdRuntime>, providers: Vec<AuthInfo>) -> anyhow::Result<()> {
    let mut tx = database.begin(Identity::system()).await?;
    AuthInfoModel::new(&mut tx).put(providers).await?;
    database.commit(tx, "test").await?;
    Ok(())
}

#[track_caller]
fn assert_refused(result: anyhow::Result<()>, name: &str) {
    let error = result.expect_err(name);
    assert_eq!(error.short_msg(), "MlDsaNotEnabled", "{error:#}");
    assert_eq!(
        error.msg(),
        format!("This backend does not accept {name} customJwt providers yet.")
    );
}

#[test]
fn put_refuses_only_an_ml_dsa_algorithm_the_deployment_does_not_use() -> anyhow::Result<()> {
    assert!(
        !*CUSTOM_JWT_ML_DSA,
        "CUSTOM_JWT_ML_DSA must be off by default, and unset when the tests run"
    );
    let es256 = custom_jwt(SignatureAlgorithm::ES256, "https://issuer.example.com");
    let ml_dsa_44 = custom_jwt(SignatureAlgorithm::MlDsa44, "https://issuer.example.com");
    let ml_dsa_44_moved = custom_jwt(SignatureAlgorithm::MlDsa44, "https://moved.example.com");
    let ml_dsa_65 = custom_jwt(SignatureAlgorithm::MlDsa65, "https://issuer.example.com");

    let tokio = ProdRuntime::init_tokio()?;
    let runtime = ProdRuntime::new(&tokio);
    let directory = tempfile::tempdir()?;
    runtime.clone().block_on("test", async {
        let database = new_database(runtime, &directory).await?;

        // A deployment with no ML-DSA provider can't push one.
        put(&database, vec![es256.clone()]).await?;
        assert_refused(
            put(&database, vec![es256.clone(), ml_dsa_44.clone()]).await,
            "ML-DSA-44",
        );
        assert_eq!(stored_providers(&database).await?, vec![es256.clone()]);

        // A provider stored while the knob was on. It is written past `put`,
        // because nothing can turn the knob on inside this process.
        let mut tx = database.begin(Identity::system()).await?;
        SystemMetadataModel::new_global(&mut tx)
            .insert(
                &AUTH_TABLE,
                AuthInfoPersisted(ml_dsa_44.clone()).try_into()?,
            )
            .await?;
        database.commit(tx, "test").await?;

        // Evaluating the same auth config again stores the same providers,
        // and an environment variable or canonical URL change may move one.
        put(&database, vec![es256.clone(), ml_dsa_44.clone()]).await?;
        put(&database, vec![es256.clone(), ml_dsa_44_moved.clone()]).await?;
        assert_eq!(
            stored_providers(&database).await?,
            vec![es256.clone(), ml_dsa_44_moved.clone()]
        );

        // An algorithm it doesn't use yet is still refused, and nothing of
        // that set is stored.
        assert_refused(
            put(
                &database,
                vec![es256.clone(), ml_dsa_44_moved.clone(), ml_dsa_65],
            )
            .await,
            "ML-DSA-65",
        );
        assert_eq!(
            stored_providers(&database).await?,
            vec![es256.clone(), ml_dsa_44_moved]
        );

        // Once it has removed the provider, adding it back is starting again.
        put(&database, vec![es256.clone()]).await?;
        assert_refused(put(&database, vec![es256, ml_dsa_44]).await, "ML-DSA-44");

        database.shutdown().await?;
        anyhow::Ok(())
    })
}
