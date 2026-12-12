use std::time::Duration;

use anyhow::{Context, Result};
use rusqlite::{OptionalExtension, params};

use super::Store;
use crate::notification::NewMail;

pub(crate) const MAX_NOTIFICATION_ATTEMPTS: u32 = 5;
const NOTIFICATION_LEASE_SECONDS: u32 = 60;

#[derive(Clone, Copy)]
pub(crate) enum NotificationMode {
    Disabled,
    HeadersOnly,
    WithPreview,
}

pub(crate) struct NotificationJob {
    pub message: NewMail,
    pub attempt: u32,
}

#[derive(Clone, Copy)]
pub(crate) enum NotificationOutcome {
    Delivered,
    RetryAfter(Duration),
    Discard,
}

impl Store {
    /// Claims a parsed delivery, or reclaims it when a prior worker's lease has expired.
    pub(crate) fn claim_notification(&self) -> Result<Option<NotificationJob>> {
        let include_preview = matches!(self.notification_mode, NotificationMode::WithPreview);
        let connection = self.database.connect()?;
        loop {
            let candidate = connection
                .query_row(
                    "SELECT q.message_id, q.attempt, q.available_at,
                        coalesce(m.header_sender, m.envelope_sender), m.recipient, m.subject,
                        CASE WHEN ? THEN q.preview END
                     FROM notification_queue q JOIN messages m ON m.id = q.message_id
                     WHERE q.available_at <= unixepoch() AND m.status IN ('ready', 'failed')
                     ORDER BY q.available_at, q.message_id LIMIT 1",
                    [include_preview],
                    |row| {
                        Ok((
                            NewMail {
                                id: row.get(0)?,
                                sender: row.get(3)?,
                                recipient: row.get(4)?,
                                subject: row.get(5)?,
                                preview: row.get(6)?,
                            },
                            row.get::<_, u32>(1)?,
                            row.get::<_, i64>(2)?,
                        ))
                    },
                )
                .optional()
                .context("read next ready notification")?;
            let Some((message, previous_attempt, available_at)) = candidate else {
                return Ok(None);
            };
            let id = message.id;

            if previous_attempt >= MAX_NOTIFICATION_ATTEMPTS {
                let affected = connection
                    .execute(
                        "DELETE FROM notification_queue
                         WHERE message_id = ? AND attempt = ? AND available_at = ?
                           AND available_at <= unixepoch()",
                        params![id, previous_attempt, available_at],
                    )
                    .with_context(|| format!("discard expired notification for message {id}"))?;
                if affected != 0 {
                    tracing::warn!(
                        message_id = id,
                        attempt = previous_attempt,
                        "final notification attempt expired"
                    );
                }
                continue;
            }

            // Match the observed schedule as well as the attempt so a concurrent reschedule wins.
            let affected = connection
                .execute(
                    "UPDATE notification_queue SET attempt = attempt + 1, available_at = unixepoch() + ?
                     WHERE message_id = ? AND attempt = ? AND available_at = ?
                       AND available_at <= unixepoch()",
                    params![NOTIFICATION_LEASE_SECONDS, id, previous_attempt, available_at],
                )
                .with_context(|| format!("claim notification for message {id}"))?;
            if affected != 0 {
                return Ok(Some(NotificationJob {
                    message,
                    attempt: previous_attempt + 1,
                }));
            }
        }
    }

    /// Schedules the next wake-up for parsed mail, including outstanding leases.
    pub(crate) fn next_notification_delay(&self) -> Result<Option<Duration>> {
        let seconds = self
            .database
            .connect()?
            .query_row(
                "SELECT max(0, q.available_at - unixepoch())
                 FROM notification_queue q JOIN messages m ON m.id = q.message_id
                 WHERE m.status IN ('ready', 'failed')
                 ORDER BY q.available_at, q.message_id LIMIT 1",
                [],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .context("read next notification time")?;
        Ok(seconds.map(|seconds| Duration::from_secs(seconds as u64)))
    }

    /// Records an outcome only if this attempt still owns the queued delivery.
    pub(crate) fn resolve_notification(
        &self,
        job: &NotificationJob,
        outcome: NotificationOutcome,
    ) -> Result<bool> {
        let id = job.message.id;
        let connection = self.database.connect()?;
        let affected = match outcome {
            NotificationOutcome::RetryAfter(delay) if job.attempt < MAX_NOTIFICATION_ATTEMPTS => {
                let seconds = delay
                    .as_secs()
                    .saturating_add(u64::from(delay.subsec_nanos() != 0));
                let seconds =
                    i64::try_from(seconds).context("notification retry delay is too long")?;
                connection.execute(
                    "UPDATE notification_queue SET available_at = unixepoch() + ?
                     WHERE message_id = ? AND attempt = ?",
                    params![seconds, id, job.attempt],
                )
            }
            NotificationOutcome::Delivered
            | NotificationOutcome::Discard
            | NotificationOutcome::RetryAfter(_) => connection.execute(
                "DELETE FROM notification_queue WHERE message_id = ? AND attempt = ?",
                params![id, job.attempt],
            ),
        }
        .with_context(|| {
            format!(
                "resolve notification attempt {} for message {id}",
                job.attempt
            )
        })?;
        Ok(affected != 0)
    }
}
