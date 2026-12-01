pub(crate) mod bark;

use std::{future::Future, pin::Pin, sync::Arc, time::Duration};

use anyhow::{Context, Result};
use tokio::{
    sync::{Notify, oneshot},
    task, time,
};
use tracing::{error, info, warn};

use crate::store::{
    MAX_NOTIFICATION_ATTEMPTS, NotificationJob, NotificationMode, NotificationOutcome, Store,
};

/// A committed delivery rendered for a notification provider.
pub(crate) struct NewMail {
    pub id: i64,
    pub sender: String,
    pub recipient: String,
    pub subject: String,
    pub preview: Option<String>,
}

pub(crate) type SendFuture<'a> = Pin<Box<dyn Future<Output = Result<(), SendFailure>> + Send + 'a>>;

pub(crate) trait NotificationBackend: Send + Sync {
    fn send<'a>(&'a self, message: &'a NewMail) -> SendFuture<'a>;
}

#[derive(Debug)]
pub(crate) enum SendFailure {
    Permanent(anyhow::Error),
    Temporary {
        cause: anyhow::Error,
        retry_after: Option<Duration>,
    },
}

impl SendFailure {
    fn permanent(cause: impl Into<anyhow::Error>) -> Self {
        Self::Permanent(cause.into())
    }

    fn temporary(cause: impl Into<anyhow::Error>, retry_after: Option<Duration>) -> Self {
        Self::Temporary {
            cause: cause.into(),
            retry_after,
        }
    }
}

/// The configured provider and the amount of mail content it may receive.
pub(crate) struct Notifications {
    pub backend: Box<dyn NotificationBackend>,
    pub include_preview: bool,
}

impl Notifications {
    pub fn mode(&self) -> NotificationMode {
        if self.include_preview {
            NotificationMode::WithPreview
        } else {
            NotificationMode::HeadersOnly
        }
    }

    pub fn start(
        self,
        store: Store,
        wake: Arc<Notify>,
        stop: oneshot::Receiver<()>,
    ) -> task::JoinHandle<()> {
        tokio::spawn(dispatch(self.backend, store, wake, stop))
    }
}

enum Work {
    Send(NotificationJob),
    Wait(Option<Duration>),
}

async fn dispatch(
    backend: Box<dyn NotificationBackend>,
    store: Store,
    wake: Arc<Notify>,
    mut stop: oneshot::Receiver<()>,
) {
    // Finish an in-flight request and record its result before exiting on graceful shutdown.
    while matches!(stop.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
        let queue = store.clone();
        let next = task::spawn_blocking(move || -> Result<Work> {
            match queue.claim_notification()? {
                Some(job) => Ok(Work::Send(job)),
                None => queue.next_notification_delay().map(Work::Wait),
            }
        })
        .await
        .context("notification queue task stopped")
        .and_then(|r| r);
        let delay = match next {
            Ok(Work::Send(job)) => {
                let outcome = delivery_outcome(&job, backend.send(&job.message).await);
                record_result(&store, job, outcome, &mut stop).await;
                continue;
            }
            Ok(Work::Wait(delay)) => delay,
            Err(cause) => {
                error!(?cause, "could not read notification queue");
                Some(Duration::from_secs(2))
            }
        };
        tokio::select! {
            _ = &mut stop => break,
            _ = wake.notified() => {},
            _ = async {
                match delay {
                    Some(delay) => time::sleep(delay).await,
                    None => std::future::pending().await,
                }
            } => {},
        }
    }
}

/// Retry a failed SQLite write without repeating a push that already reached the provider.
async fn record_result(
    store: &Store,
    job: NotificationJob,
    outcome: NotificationOutcome,
    stop: &mut oneshot::Receiver<()>,
) {
    let job = Arc::new(job);
    let message_id = job.message.id;
    loop {
        let store = store.clone();
        let claim = job.clone();
        let result = task::spawn_blocking(move || store.resolve_notification(&claim, outcome))
            .await
            .context("notification result task stopped")
            .and_then(|result| result);
        match result {
            Ok(true) => return,
            Ok(false) => {
                warn!(message_id, "notification claim was superseded");
                return;
            }
            Err(cause) => error!(message_id, ?cause, "could not record notification result"),
        }
        tokio::select! {
            _ = &mut *stop => return,
            _ = time::sleep(Duration::from_secs(2)) => {},
        }
    }
}

fn delivery_outcome(job: &NotificationJob, result: Result<(), SendFailure>) -> NotificationOutcome {
    let message_id = job.message.id;
    let attempt = job.attempt;
    match result {
        Ok(()) => {
            info!(message_id, attempt, "notification accepted by provider");
            NotificationOutcome::Delivered
        }
        Err(SendFailure::Temporary { cause, retry_after }) => {
            match retry_delay(attempt, retry_after) {
                Some(delay) => {
                    warn!(
                        message_id,
                        attempt,
                        retry_in_seconds = delay.as_secs(),
                        ?cause,
                        "notification will retry"
                    );
                    NotificationOutcome::RetryAfter(delay)
                }
                None => {
                    error!(
                        message_id,
                        attempt,
                        ?retry_after,
                        ?cause,
                        "notification retry limit reached"
                    );
                    NotificationOutcome::Discard
                }
            }
        }
        Err(SendFailure::Permanent(cause)) => {
            error!(message_id, attempt, ?cause, "notification rejected");
            NotificationOutcome::Discard
        }
    }
}

fn retry_delay(attempt: u32, retry_after: Option<Duration>) -> Option<Duration> {
    const BACKOFF_SECONDS: [u64; MAX_NOTIFICATION_ATTEMPTS as usize - 1] = [30, 120, 600, 3600];
    let seconds = *BACKOFF_SECONDS.get(attempt.checked_sub(1)? as usize)?;
    let delay = Duration::from_secs(seconds).max(retry_after.unwrap_or_default());
    // Mail alerts get stale. End the job if the server asks us to wait more than a day.
    (delay <= Duration::from_secs(86_400)).then_some(delay)
}

#[cfg(test)]
mod tests;
