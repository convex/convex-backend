use metrics::{
    log_counter,
    log_distribution,
    prometheus::VMHistogramVec,
    register_convex_counter,
    register_convex_histogram,
    StaticMetricLabel,
    Timer,
};

register_convex_histogram!(
    TABLE_ITERATOR_PAGE_SECONDS,
    "Time spent in one phase of fetching a TableIterator page: `ts` picks the page's read \
     timestamp, `scan` runs the index scan",
    &["phase"]
);
pub fn page_timer(phase: &'static str) -> Timer<VMHistogramVec> {
    let mut timer = Timer::new_with_labels(&TABLE_ITERATOR_PAGE_SECONDS);
    timer.add_label(StaticMetricLabel::new("phase", phase));
    timer
}

register_convex_counter!(
    TABLE_ITERATOR_PAGE_SIZE_REDUCTIONS_TOTAL,
    "Number of times a TableIterator halved its page size after a page read timed out"
);
pub fn log_page_size_reduction() {
    log_counter(&TABLE_ITERATOR_PAGE_SIZE_REDUCTIONS_TOTAL, 1);
}

register_convex_histogram!(
    TABLE_ITERATOR_PAGE_SIZE_DOCUMENTS,
    "Page size, in documents, of each TableIterator page read that succeeded"
);
pub fn log_page_size(page_size: usize) {
    log_distribution(&TABLE_ITERATOR_PAGE_SIZE_DOCUMENTS, page_size as f64);
}
