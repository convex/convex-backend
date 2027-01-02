//! Production implementation of the Runtime trait.

use std::{
    future::Future,
    pin::Pin,
    sync::LazyLock,
    task::{
        ready,
        Poll,
    },
    thread,
    time::{
        Instant,
        SystemTime,
    },
};

use async_trait::async_trait;
use common::{
    knobs::{
        RUNTIME_DISABLE_LIFO_SLOT,
        RUNTIME_STACK_SIZE,
        RUNTIME_WORKER_THREADS,
    },
    pause::PauseClient,
    runtime::{
        propagate_tracing,
        propagate_tracing_blocking,
        register_tokio_runtime_metrics,
        JoinError,
        Runtime,
        SpawnHandle,
        TokioSpawnHandle,
        GLOBAL_TASK_MANAGER,
    },
};
use futures::{
    future::FusedFuture,
    FutureExt,
};
use rand::RngCore;
use tokio::{
    runtime::{
        Builder,
        Handle as TokioRuntimeHandle,
        Runtime as TokioRuntime,
    },
    sync::oneshot,
    time::{
        sleep,
        Duration,
    },
};
use tokio_metrics_collector::TaskMonitor;

static INSTANT_EPOCH: LazyLock<Instant> = LazyLock::new(Instant::now);

pub struct ThreadHandle {
    cancel: Option<oneshot::Sender<()>>,
    done: Option<oneshot::Receiver<bool>>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl SpawnHandle for ThreadHandle {
    fn shutdown(&mut self) {
        if let Some(cancel) = self.cancel.take() {
            let _ = cancel.send(());
        }
    }

    fn poll_join(&mut self, cx: &mut std::task::Context<'_>) -> Poll<Result<(), JoinError>> {
        if let Some(done) = &mut self.done {
            let result = ready!(Pin::new(done).poll(cx));
            self.done = None;
            match result {
                // the future was not canceled
                Ok(false) => Poll::Ready(Ok(())),
                // the future was canceled by `.shutdown()`
                Ok(true) => Poll::Ready(Err(JoinError::Canceled)),
                Err(_) => {
                    let join_r = self.handle.take().expect("Future completed twice?").join();
                    // Otherwise look at the result from `std::thread` to see if it panicked.
                    let join_err =
                        join_r.expect_err("Future didn't exit cleanly but didn't panic?");
                    Poll::Ready(Err(JoinError::Panicked(anyhow::anyhow!("{:?}", join_err))))
                },
            }
        } else {
            Poll::Ready(Ok(()))
        }
    }

    fn detach(mut self: Box<Self>) {
        self.cancel.take();
    }
}

impl Drop for ThreadHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl ThreadHandle {
    fn spawn<Fut, F>(name: String, tokio_handle: TokioRuntimeHandle, f: F) -> Self
    where
        Fut: Future<Output = ()>,
        F: FnOnce() -> Fut + Send + 'static,
    {
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let (done_tx, done_rx) = oneshot::channel();
        let thread_handle = thread::Builder::new()
            .stack_size(*RUNTIME_STACK_SIZE)
            .name(name)
            .spawn(move || {
                let _guard = tokio_handle.enter();
                let thread_body = async move {
                    let future = f();
                    tokio::pin!(future);
                    let was_canceled = tokio::select! {
                        r = cancel_rx => {
                            if r.is_ok() {
                                true
                            } else {
                                future.await;
                                false
                            }
                        },
                        _ = &mut future => false,
                    };
                    let _ = done_tx.send(was_canceled);
                };
                tokio_handle.block_on(thread_body);
            })
            .expect("Failed to start thread");
        ThreadHandle {
            handle: Some(thread_handle),
            cancel: Some(cancel_tx),
            done: Some(done_rx),
        }
    }
}

/// Runtime for running in production that sleeps for wallclock time, doesn't
/// mock out any functionality, etc.
#[derive(Clone)]
pub struct ProdRuntime {
    rt: TokioRuntimeHandle,
    pause_client: PauseClient,
}

impl ProdRuntime {
    pub fn init_tokio() -> anyhow::Result<TokioRuntime> {
        assert!(
            TokioRuntimeHandle::try_current().is_err(),
            "Tried to create a `ProdRuntime` from within a Tokio context. Are you using \
             `#[tokio::main]` or `#[tokio::test]`?"
        );
        let mut tokio_builder = Builder::new_multi_thread();
        tokio_builder.thread_stack_size(*RUNTIME_STACK_SIZE);
        if *RUNTIME_WORKER_THREADS > 0 {
            tokio_builder.worker_threads(*RUNTIME_WORKER_THREADS);
        }
        if *RUNTIME_DISABLE_LIFO_SLOT {
            tokio_builder.disable_lifo_slot();
        }
        let tokio_rt = tokio_builder.enable_all().build()?;
        register_tokio_runtime_metrics(tokio_rt.handle());

        // Register a no-op SIGUSR1 handler so services don't crash when
        // receiving an unintended signal (the default disposition is to
        // terminate the process). The OS-level handler persists for the
        // lifetime of the process once registered.
        #[cfg(unix)]
        {
            let _guard = tokio_rt.enter();
            let _sig =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::user_defined1())
                    .expect("Failed to register SIGUSR1 handler");
        }

        Ok(tokio_rt)
    }

    pub fn task_monitor(name: &'static str) -> TaskMonitor {
        GLOBAL_TASK_MANAGER.lock().get(name)
    }

    /// Create a new tokio-based runtime.
    /// Expected usage:
    /// ```rust
    /// use runtime::prod::ProdRuntime;
    /// fn main() -> anyhow::Result<()> {
    ///     let tokio = ProdRuntime::init_tokio()?;
    ///     let rt = ProdRuntime::new(&tokio);
    ///     rt.block_on(async {});
    ///     Ok(())
    /// }
    /// ```
    /// The `tokio_rt` should live for the duration of `main`.
    /// At the end of `main` its `Drop` will run and join all spawned futures,
    /// which should include all references to the handle `ProdRuntime`.
    /// If `ProdRuntime` is used after the associated `TokioRuntime` has been
    /// dropped, it will panic. A process that uses
    /// [`Runtime::spawn_thread`] should end `main` with
    /// [`ProdRuntime::leave_running`] instead of dropping the runtime.
    pub fn new(tokio_rt: &TokioRuntime) -> Self {
        let handle = tokio_rt.handle().clone();

        Self {
            rt: handle,
            pause_client: PauseClient::new(),
        }
    }

    /// Ends `main` without dropping the Tokio runtime.
    ///
    /// Dropping the runtime shuts down its time driver, after which polling a
    /// timer panics ("A Tokio 1.x context was found, but it is being
    /// shutdown"). The runtime waits for its own tasks, but not for threads it
    /// doesn't own: threads from [`Runtime::spawn_thread`] run their future
    /// inside `Handle::block_on` and are told to stop but never joined, and a
    /// worker inside `block_in_place` has handed its core off. The first of
    /// them to poll a timer after the drop panics, and with `panic = "abort"`
    /// the process dies on its way out (exit code 139 as PID 1 in a
    /// container). It races the exit of the process, so it shows up on hosts
    /// with few CPUs.
    ///
    /// Call this only once the orderly shutdown has returned: what is left in
    /// the runtime is then freed by the exit of the process.
    pub fn leave_running(tokio_rt: TokioRuntime) {
        std::mem::forget(tokio_rt);
    }

    pub fn block_on<F: Future>(&self, name: &'static str, f: F) -> F::Output {
        let monitor = GLOBAL_TASK_MANAGER.lock().get(name);
        self.rt.block_on(monitor.instrument(f))
    }
}

#[async_trait]
impl Runtime for ProdRuntime {
    fn wait(&self, duration: Duration) -> Pin<Box<dyn FusedFuture<Output = ()> + Send + 'static>> {
        Box::pin(sleep(duration).fuse())
    }

    fn spawn(
        &self,
        name: &'static str,
        f: impl Future<Output = ()> + Send + 'static,
    ) -> Box<dyn SpawnHandle> {
        let monitor = GLOBAL_TASK_MANAGER.lock().get(name);
        let handle = self.rt.spawn(propagate_tracing(monitor.instrument(f)));
        Box::new(TokioSpawnHandle::from(handle))
    }

    fn spawn_thread<Fut: Future<Output = ()>, F: FnOnce() -> Fut + Send + 'static>(
        &self,
        name: &str,
        f: F,
    ) -> Box<dyn SpawnHandle> {
        Box::new(ThreadHandle::spawn(
            name.to_owned(),
            self.rt.clone(),
            propagate_tracing_blocking(move || propagate_tracing(f())),
        ))
    }

    fn system_time(&self) -> SystemTime {
        SystemTime::now()
    }

    fn monotonic_now(&self) -> tokio::time::Instant {
        // Guarantee that all `ProdInstant`s handed out are after `SYNC_EPOCH`.
        LazyLock::force(&INSTANT_EPOCH);
        tokio::time::Instant::now()
    }

    fn rng(&self) -> Box<dyn RngCore> {
        // `rand`'s default RNG is designed to be cryptographically secure:
        // > The PRNG algorithm in StdRng is chosen to be efficient on the current
        // platform, to be > statistically strong and unpredictable (meaning a
        // cryptographically secure PRNG). (Source: https://docs.rs/rand/latest/rand/rngs/struct.StdRng.html)
        Box::new(rand::rng())
    }

    fn pause_client(&self) -> PauseClient {
        self.pause_client.clone()
    }
}

#[cfg(test)]
mod tests {
    use std::{
        future::poll_fn,
        sync::mpsc,
        time::Duration,
    };

    use common::runtime::{
        JoinError,
        Runtime,
    };
    use tokio::runtime::Runtime as TokioRuntime;

    use super::ProdRuntime;

    /// Spawns a thread with `spawn_thread`, like an isolate's, that sleeps for
    /// `timer` and has polled its sleep at least once when `end_main` gets
    /// the runtime, and returns how the thread ended.
    fn thread_on_timer_at_end_of_main(
        timer: Duration,
        end_main: impl FnOnce(TokioRuntime),
    ) -> Result<(), JoinError> {
        let tokio = ProdRuntime::init_tokio().unwrap();
        let runtime = ProdRuntime::new(&tokio);
        let (polled_tx, polled_rx) = mpsc::channel();
        let mut handle = runtime.spawn_thread("isolate", move || async move {
            let mut sleep = std::pin::pin!(tokio::time::sleep(timer));
            poll_fn(|cx| {
                let poll = sleep.as_mut().poll(cx);
                let _ = polled_tx.send(());
                poll
            })
            .await;
        });
        polled_rx.recv().unwrap();
        end_main(tokio);
        futures::executor::block_on(poll_fn(|cx| handle.poll_join(cx)))
    }

    #[test]
    fn test_dropping_runtime_panics_thread_on_timer() {
        // Only the shutdown of the time driver can wake the thread.
        let ended = thread_on_timer_at_end_of_main(Duration::from_secs(3600), drop);
        assert!(matches!(ended, Err(JoinError::Panicked(_))), "{ended:?}");
    }

    #[test]
    fn test_leave_running_does_not_panic_thread_on_timer() {
        // The thread has to finish on its own.
        let ended =
            thread_on_timer_at_end_of_main(Duration::from_millis(10), ProdRuntime::leave_running);
        assert!(ended.is_ok(), "{ended:?}");
    }
}
