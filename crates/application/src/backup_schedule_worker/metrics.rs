use std::time::Duration;

use metrics::{
    log_counter,
    log_distribution,
    register_convex_counter,
    register_convex_histogram,
};

register_convex_histogram!(
    SCHEDULED_BACKUP_LAG_SECONDS,
    "Lateness when the worker processes a due backup schedule"
);

pub(super) fn log_scheduled_backup_lag(lag: Duration) {
    log_distribution(&SCHEDULED_BACKUP_LAG_SECONDS, lag.as_secs_f64());
}

register_convex_counter!(
    CUSTOM_BACKUP_SCHEDULE_READS_TOTAL,
    "Custom backup schedule reads"
);

pub(super) fn log_custom_backup_schedule_read() {
    log_counter(&CUSTOM_BACKUP_SCHEDULE_READS_TOTAL, 1);
}
