use anyhow::{Context, Result};
use rusqlite::{OptionalExtension, params};

use super::{NotificationMode, Store};
use crate::mime;

impl Store {
    /// Records the SMTP envelope and MIME bytes before the delivery is acknowledged.
    pub fn ingest(&self, sender: &str, recipient: &str, raw: &[u8]) -> Result<i64> {
        let mut connection = self.database.connect()?;
        let transaction = connection.transaction().context("begin delivery storage")?;
        transaction.execute(
            "INSERT INTO messages (envelope_sender, recipient, recipient_key, search_envelope_sender)
             VALUES (?, ?, ?, ?)",
            params![sender, recipient, recipient.to_lowercase(), sender.to_lowercase()],
        ).context("record SMTP envelope")?;
        let id = transaction.last_insert_rowid();
        transaction
            .execute(
                "INSERT INTO message_sources (message_id, raw) VALUES (?, ?)",
                params![id, raw],
            )
            .with_context(|| format!("record original MIME for message {id}"))?;
        if !matches!(self.notification_mode, NotificationMode::Disabled) {
            let include_preview = matches!(self.notification_mode, NotificationMode::WithPreview);
            transaction
                .execute(
                    "INSERT INTO notification_queue (message_id, include_preview) VALUES (?, ?)",
                    params![id, include_preview],
                )
                .with_context(|| format!("enqueue notification for message {id}"))?;
        }
        transaction
            .commit()
            .with_context(|| format!("commit delivery {id}"))?;
        Ok(id)
    }

    /// Parses the oldest pending delivery and saves its contents in one commit.
    pub fn process_next(&self) -> Result<bool> {
        let mut connection = self.database.connect()?;
        let delivery: Option<(i64, Vec<u8>, bool)> = connection
            .query_row(
                "SELECT m.id, src.raw, coalesce(q.include_preview, 0)
             FROM messages m JOIN message_sources src ON src.message_id = m.id
             LEFT JOIN notification_queue q ON q.message_id = m.id
             WHERE m.status = 'pending' ORDER BY m.id LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .context("read next pending message")?;
        let Some((id, raw, include_preview)) = delivery else {
            return Ok(false);
        };

        // Parsing may be slow. The connection acquires its write lock only after decoding.
        let message =
            match mime::parse(&raw, include_preview) {
                Ok(message) => message,
                Err(error) => {
                    let affected = connection.execute(
                    "UPDATE messages SET status = 'failed' WHERE id = ? AND status = 'pending'",
                    [id],
                ).with_context(|| format!("record MIME parse failure for message {id}"))?;
                    if affected != 0 {
                        tracing::warn!(message_id = id, %error, "MIME parsing failed");
                    }
                    return Ok(true);
                }
            };

        let search_sender = message.sender.as_deref().unwrap_or_default().to_lowercase();
        let search_subject = message.subject.to_lowercase();
        let search_body = message.search_body();
        let (html, resources) = message
            .html
            .map(|body| (Some(body.document), body.resources))
            .unwrap_or_default();
        let resources = serde_json::to_string(&resources).context("encode external resources")?;
        let transaction = connection
            .transaction()
            .context("begin parsed message update")?;
        let affected = transaction
            .execute(
                "UPDATE messages SET header_sender = ?, subject = ?, text = ?, html = ?, external_resources = ?,
                search_header_sender = ?, search_subject = ?, search_body = ?, status = 'ready'
             WHERE id = ? AND status = 'pending'",
                params![
                    message.sender,
                    message.subject,
                    message.text,
                    html,
                    resources,
                    search_sender,
                    search_subject,
                    search_body,
                    id
                ],
            )
            .with_context(|| format!("update parsed message {id}"))?;

        if affected != 0
            && let Some(preview) = &message.preview
        {
            transaction
                .execute(
                    "UPDATE notification_queue SET preview = ? WHERE message_id = ?",
                    params![preview, id],
                )
                .with_context(|| format!("record notification preview for message {id}"))?;
        }

        if affected != 0 && !message.attachments.is_empty() {
            let mut statement = transaction
                .prepare(
                    "INSERT INTO attachments (message_id, part, name, data) VALUES (?, ?, ?, ?)",
                )
                .context("prepare parsed attachment insert")?;
            for attachment in &message.attachments {
                statement
                    .execute(params![
                        id,
                        attachment.part,
                        attachment.name,
                        attachment.data
                    ])
                    .with_context(|| {
                        format!("record attachment {} for message {id}", attachment.part)
                    })?;
            }
        }
        transaction
            .commit()
            .with_context(|| format!("commit parsed message {id}"))?;
        Ok(true)
    }
}
