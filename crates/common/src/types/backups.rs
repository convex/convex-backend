use errors::ErrorMetadata;
use saffron::parse::{
    CronExpr,
    DayOfMonthExpr,
    DayOfWeekExpr,
    Expr,
    Exprs,
    OrsExpr,
};
use serde::{
    Deserialize,
    Deserializer,
    Serialize,
};
use utoipa::ToSchema;

/// A backup. All times are milliseconds since the Unix epoch.
#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Backup {
    /// Backup is queued and can be canceled.
    #[schema(title = "requested")]
    Requested(RequestedBackup),
    /// Convex is creating the backup, which can be canceled.
    #[schema(title = "inProgress")]
    InProgress(InProgressBackup),
    /// Backup is ready to download or restore until `expirationTime`.
    #[schema(title = "complete")]
    Complete(CompleteBackup),
    /// Visible for 30 days after `failedTime`, with optional `error.message`.
    #[schema(title = "failed")]
    Failed(FailedBackup),
    /// Backup was canceled and stays visible for 30 days after `canceledTime`.
    #[schema(title = "canceled")]
    Canceled(CanceledBackup),
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RequestedBackup {
    #[serde(flatten)]
    pub base: BackupBase,
    pub expiration_time: i64,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InProgressBackup {
    #[serde(flatten)]
    pub base: BackupBase,
    pub start_time: i64,
    pub expiration_time: i64,
    #[schema(required = true)]
    pub progress_message: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CompleteBackup {
    #[serde(flatten)]
    pub base: BackupBase,
    pub start_time: i64,
    pub completed_time: i64,
    pub expiration_time: i64,
    /// Size in bytes. Legacy backups with no stored size report zero.
    pub size_bytes: u64,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct FailedBackup {
    #[serde(flatten)]
    pub base: BackupBase,
    pub start_time: i64,
    pub failed_time: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub error: Option<BackupError>,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
pub struct BackupError {
    pub message: String,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanceledBackup {
    #[serde(flatten)]
    pub base: BackupBase,
    #[schema(required = true)]
    pub start_time: Option<i64>,
    pub canceled_time: i64,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BackupBase {
    pub id: String,
    pub source_deployment_name: String,
    pub include_storage: bool,
    pub requested_time: i64,
}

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

#[derive(Deserialize)]
#[serde(untagged)]
pub enum BackupScheduleRequest {
    Legacy(SetBackupScheduleRequest),
    Published(SetPublishedBackupScheduleRequest),
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetPublishedBackupScheduleRequest {
    // Validate the combination in the handler to preserve InvalidBackupSchedule.
    #[serde(flatten)]
    #[schema(inline, value_type = BackupScheduleRecurrence)]
    recurrence: RequestedBackupScheduleRecurrence,
    #[serde(flatten)]
    #[schema(inline)]
    time: BackupScheduleTime,
    /// How long to keep each backup, in seconds.
    #[schema(
        nullable = false,
        minimum = 604800,
        maximum = 2592000,
        default = 604800
    )]
    expiration_delta_secs: Option<u64>,
    /// Whether to include file storage in each backup.
    #[schema(nullable = false, default = true)]
    include_storage: Option<bool>,
}

impl BackupScheduleRequest {
    pub fn into_cron_request(self) -> anyhow::Result<SetBackupScheduleRequest> {
        let request = match self {
            Self::Legacy(request) => return Ok(request),
            Self::Published(request) => request,
        };
        let BackupScheduleTime {
            hour_utc,
            minute_utc,
        } = request.time;
        let day = match (request.recurrence.frequency, request.recurrence.day_of_week) {
            (Frequency::Daily, None) => "*".to_owned(),
            (Frequency::Weekly, Some(day)) => (day as u8).to_string(),
            _ => {
                return Err(invalid_backup_schedule(
                    "dayOfWeek is required for weekly schedules and omitted for daily schedules",
                ))
            },
        };
        if hour_utc > 23 || minute_utc > 59 {
            return Err(invalid_backup_schedule(
                "hourUtc must be between 0 and 23 and minuteUtc between 0 and 59",
            ));
        }
        Ok(SetBackupScheduleRequest {
            cronspec: format!("{minute_utc} {hour_utc} * * {day}"),
            expiration_delta_secs: request.expiration_delta_secs,
            include_storage: request.include_storage,
        })
    }
}

fn invalid_backup_schedule(message: &'static str) -> anyhow::Error {
    anyhow::anyhow!(ErrorMetadata::bad_request("InvalidBackupSchedule", message))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestedBackupScheduleRecurrence {
    frequency: Frequency,
    #[serde(default, deserialize_with = "deserialize_day_of_week")]
    day_of_week: Option<BackupScheduleDay>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Frequency {
    Daily,
    Weekly,
}

#[derive(Clone, Copy, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum BackupScheduleDay {
    // Saffron numbers weekdays starting with Sunday at 0.
    Sunday,
    Monday,
    Tuesday,
    Wednesday,
    Thursday,
    Friday,
    Saturday,
}

impl BackupScheduleDay {
    fn from_cron(day: saffron::parse::DayOfWeek) -> Self {
        [
            Self::Sunday,
            Self::Monday,
            Self::Tuesday,
            Self::Wednesday,
            Self::Thursday,
            Self::Friday,
            Self::Saturday,
        ][usize::from(u8::from(day))]
    }
}

fn deserialize_day_of_week<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<BackupScheduleDay>, D::Error> {
    BackupScheduleDay::deserialize(deserializer).map(Some)
}

#[derive(Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
struct BackupScheduleTime {
    /// Hour of the day in UTC.
    #[schema(maximum = 23)]
    hour_utc: u8,
    /// Minute of the hour in UTC.
    #[schema(maximum = 59)]
    minute_utc: u8,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BackupScheduleResponse {
    #[schema(ignore)]
    pub cronspec: String,
    /// How long each backup is kept, in seconds (7 to 30 days).
    pub expiration_delta_secs: u64,
    /// Whether file storage is included in each backup.
    pub include_storage: bool,
    /// When the next backup starts, in milliseconds since the Unix epoch.
    pub next_run: i64,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum BackupScheduleBody {
    Published(PublishedBackupSchedule),
    Legacy(BackupScheduleResponse),
}

#[derive(Serialize, ToSchema)]
#[schema(as = BackupSchedule)]
pub struct PublishedBackupSchedule {
    #[serde(flatten)]
    #[schema(inline)]
    recurrence: BackupScheduleRecurrence,
    #[serde(flatten)]
    #[schema(inline)]
    time: BackupScheduleTime,
    #[serde(flatten)]
    #[schema(inline)]
    legacy: BackupScheduleResponse,
}

#[derive(Serialize, ToSchema)]
#[serde(tag = "frequency", rename_all = "lowercase")]
enum BackupScheduleRecurrence {
    #[schema(title = "daily")]
    Daily {},
    #[schema(title = "weekly")]
    #[serde(rename_all = "camelCase")]
    Weekly {
        /// Day of the week in UTC.
        day_of_week: BackupScheduleDay,
    },
}

impl From<BackupScheduleResponse> for BackupScheduleBody {
    fn from(legacy: BackupScheduleResponse) -> Self {
        let Some((recurrence, time)) = describe_cron_schedule(&legacy.cronspec) else {
            return Self::Legacy(legacy);
        };
        Self::Published(PublishedBackupSchedule {
            recurrence,
            time,
            legacy,
        })
    }
}

pub fn is_daily_or_weekly_backup_schedule(cronspec: &str) -> bool {
    describe_cron_schedule(cronspec).is_some()
}

fn describe_cron_schedule(
    cronspec: &str,
) -> Option<(BackupScheduleRecurrence, BackupScheduleTime)> {
    let CronExpr {
        minutes: Expr::Many(minutes),
        hours: Expr::Many(hours),
        doms: DayOfMonthExpr::All,
        months: Expr::All,
        dows,
        ..
    } = cronspec.parse().ok()?
    else {
        return None;
    };
    let time = BackupScheduleTime {
        hour_utc: single_cron_value(hours)?.into(),
        minute_utc: single_cron_value(minutes)?.into(),
    };
    let recurrence = match dows {
        DayOfWeekExpr::All => BackupScheduleRecurrence::Daily {},
        DayOfWeekExpr::Many(days) => BackupScheduleRecurrence::Weekly {
            day_of_week: BackupScheduleDay::from_cron(single_cron_value(days)?),
        },
        _ => return None,
    };
    Some((recurrence, time))
}

fn single_cron_value<T>(exprs: Exprs<T>) -> Option<T> {
    let mut exprs = exprs.into_iter();
    match (exprs.next(), exprs.next()) {
        (Some(OrsExpr::One(value)), None) => Some(value),
        _ => None,
    }
}
