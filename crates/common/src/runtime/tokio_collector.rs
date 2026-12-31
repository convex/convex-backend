//! Exports Tokio's runtime metrics to Prometheus.

use std::{
    collections::HashMap,
    sync::Once,
    time::Duration,
};

use metrics::{
    metric_help,
    metric_name,
    MetricHelp,
    MetricName,
    CONVEX_METRICS_REGISTRY,
};
use prometheus::{
    core::{
        Collector,
        Desc,
    },
    proto::{
        Counter,
        Gauge,
        Metric,
        MetricFamily,
        MetricType,
    },
};
use tokio::runtime::{
    Handle,
    RuntimeMetrics,
};

/// Exports the runtime's metrics from this process's `/metrics` endpoint. They
/// have no runtime label, so only the first runtime registered in a process is
/// exported.
pub fn register_tokio_runtime_metrics(handle: &Handle) {
    static REGISTERED: Once = Once::new();
    REGISTERED.call_once(|| {
        CONVEX_METRICS_REGISTRY
            .register(Box::new(TokioRuntimeCollector::new(handle.metrics())))
            .expect("Metric initialization failed");
    });
}

/// Reads Tokio's internal counters.
struct TokioRuntimeCollector {
    metrics: RuntimeMetrics,
    descs: Vec<Desc>,
}

impl TokioRuntimeCollector {
    fn new(metrics: RuntimeMetrics) -> Self {
        let descs = metric_families(&metrics)
            .iter()
            .map(|family| {
                Desc::new(
                    family.name().to_owned(),
                    family.help().to_owned(),
                    vec![],
                    HashMap::new(),
                )
                .expect("Metric initialization failed")
            })
            .collect();
        Self { metrics, descs }
    }
}

impl Collector for TokioRuntimeCollector {
    fn desc(&self) -> Vec<&Desc> {
        self.descs.iter().collect()
    }

    fn collect(&self) -> Vec<MetricFamily> {
        metric_families(&self.metrics)
    }
}

fn metric_families(metrics: &RuntimeMetrics) -> Vec<MetricFamily> {
    let workers = 0..metrics.num_workers();
    vec![
        gauge(
            metric_name!("tokio_worker_threads"),
            metric_help!("Number of Tokio worker threads"),
            metrics.num_workers(),
        ),
        gauge(
            metric_name!("tokio_alive_tasks_total"),
            metric_help!("Number of Tokio tasks that have been spawned and have not finished"),
            metrics.num_alive_tasks(),
        ),
        gauge(
            metric_name!("tokio_global_queue_depth_total"),
            metric_help!(
                "Number of runnable tasks in Tokio's global queue, which takes tasks woken from \
                 outside a worker thread and overflow from full local queues"
            ),
            metrics.global_queue_depth(),
        ),
        gauge(
            metric_name!("tokio_local_queue_depth_total"),
            metric_help!("Number of runnable tasks in the Tokio workers' local queues"),
            workers
                .clone()
                .map(|worker| metrics.worker_local_queue_depth(worker))
                .sum(),
        ),
        gauge(
            metric_name!("tokio_blocking_threads"),
            metric_help!(
                "Number of threads in Tokio's blocking pool, idle or not, beyond the worker \
                 threads"
            ),
            metrics.num_blocking_threads(),
        ),
        gauge(
            metric_name!("tokio_idle_blocking_threads"),
            metric_help!("Number of idle threads in Tokio's blocking pool"),
            metrics.num_idle_blocking_threads(),
        ),
        gauge(
            metric_name!("tokio_blocking_queue_depth_total"),
            metric_help!(
                "Number of spawn_blocking and block_in_place calls waiting for a thread in \
                 Tokio's blocking pool"
            ),
            metrics.blocking_queue_depth(),
        ),
        counter(
            metric_name!("tokio_worker_busy_seconds_total"),
            metric_help!(
                "Total time Tokio workers spent running tasks rather than parked or looking for \
                 work. A lower bound: each block_in_place call discards the time since the worker \
                 last parked or looked for tasks"
            ),
            workers
                .clone()
                .map(|worker| metrics.worker_total_busy_duration(worker))
                .sum::<Duration>()
                .as_secs_f64(),
        ),
        counter(
            metric_name!("tokio_worker_parks_total"),
            metric_help!("Number of times a Tokio worker ran out of tasks and parked"),
            workers
                .clone()
                .map(|worker| metrics.worker_park_count(worker))
                .sum::<u64>() as f64,
        ),
        counter(
            metric_name!("tokio_worker_noop_parks_total"),
            metric_help!(
                "Number of times a Tokio worker parked without having polled a task since it last \
                 parked"
            ),
            workers
                .map(|worker| metrics.worker_noop_count(worker))
                .sum::<u64>() as f64,
        ),
    ]
}

fn gauge(name: MetricName, help: MetricHelp, value: usize) -> MetricFamily {
    let mut gauge = Gauge::default();
    gauge.set_value(value as f64);
    metric_family(name, help, MetricType::GAUGE, Metric::from_gauge(gauge))
}

fn counter(name: MetricName, help: MetricHelp, value: f64) -> MetricFamily {
    let mut counter = Counter::default();
    counter.set_value(value);
    let mut metric = Metric::default();
    metric.set_counter(counter);
    metric_family(name, help, MetricType::COUNTER, metric)
}

fn metric_family(
    name: MetricName,
    help: MetricHelp,
    metric_type: MetricType,
    metric: Metric,
) -> MetricFamily {
    let mut family = MetricFamily::default();
    family.set_name(name.to_string());
    family.set_help(help.to_string());
    family.set_field_type(metric_type);
    family.set_metric(vec![metric]);
    family
}
