use serde::{
    Deserialize,
    Serialize,
};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestCloudExportResponse {
    pub snapshot_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetBackupScheduleRequest {
    pub cronspec: String,
    pub expiration_delta_secs: Option<u64>,
    pub include_storage: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupScheduleResponse {
    pub cronspec: String,
    pub expiration_delta_secs: u64,
    pub include_storage: bool,
    /// Unix timestamp in milliseconds.
    pub next_run: i64,
}
