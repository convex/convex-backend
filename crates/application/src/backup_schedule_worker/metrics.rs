use std::time::Duration;

use metrics::{
    log_distribution,
    register_convex_histogram,
};

register_convex_histogram!(
    SCHEDULED_BACKUP_LAG_SECONDS,
    "Lateness when the worker processes a due backup schedule"
);

pub(super) fn log_scheduled_backup_lag(lag: Duration) {
    log_distribution(&SCHEDULED_BACKUP_LAG_SECONDS, lag.as_secs_f64());
}
