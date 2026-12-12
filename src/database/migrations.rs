use anyhow::{Context, Result};
use rusqlite::{OptionalExtension, Transaction, params};
use tracing::{info, warn};

use crate::mime;

/// Existing deliveries must not enqueue new notifications.
pub(super) fn v1_to_v2(transaction: &Transaction<'_>) -> Result<()> {
    transaction
        .execute_batch(
            "CREATE TABLE notification_queue (
                message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
                attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
                available_at INTEGER NOT NULL DEFAULT (unixepoch()),
                include_preview INTEGER NOT NULL CHECK (include_preview IN (0, 1)),
                preview TEXT
            ) STRICT;
            CREATE INDEX notifications_by_availability ON notification_queue (available_at, message_id);",
        )
        .context("create notification queue")
}

/// Replace stripped HTML fragments with reader documents before the mailbox opens.
pub(super) fn v2_to_v3(transaction: &Transaction<'_>) -> Result<()> {
    transaction
        .execute_batch(
            "ALTER TABLE messages ADD COLUMN external_resources TEXT NOT NULL DEFAULT '[]';
            CREATE TABLE mailbox_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                auto_load_remote_content INTEGER NOT NULL CHECK (auto_load_remote_content IN (0, 1))
            ) STRICT;
            INSERT INTO mailbox_settings (id, auto_load_remote_content) VALUES (1, 0);",
        )
        .context("add mailbox reading preferences and external resource lists")?;

    // Finish the scan before updating messages. Load only one MIME source at a time.
    let ids = transaction
        .prepare("SELECT id FROM messages WHERE html IS NOT NULL")
        .context("prepare HTML message scan")?
        .query_map([], |row| row.get::<_, i64>(0))
        .context("query HTML messages")?
        .collect::<rusqlite::Result<Vec<_>>>()
        .context("read HTML message IDs")?;
    let mut source = transaction
        .prepare("SELECT raw FROM message_sources WHERE message_id = ?")
        .context("prepare original MIME lookup")?;
    let mut update = transaction
        .prepare("UPDATE messages SET html = ?, external_resources = ? WHERE id = ?")
        .context("prepare HTML message update")?;

    info!(messages = ids.len(), "rebuilding HTML from original mail");
    for id in ids {
        let raw = source
            .query_row([id], |row| row.get::<_, Vec<u8>>(0))
            .optional()
            .with_context(|| format!("read original MIME for message {id}"))?;
        let Some(raw) = raw else {
            warn!(
                message_id = id,
                "missing original MIME, keeping existing HTML"
            );
            continue;
        };
        let body = match mime::restore_html(&raw) {
            Ok(Some(body)) => body,
            Ok(None) => {
                warn!(
                    message_id = id,
                    "no HTML in original MIME, keeping existing HTML"
                );
                continue;
            }
            Err(error) => {
                warn!(message_id = id, %error, "cannot parse original MIME, keeping existing HTML");
                continue;
            }
        };
        let resources = serde_json::to_string(&body.resources)
            .with_context(|| format!("encode external resources for message {id}"))?;
        update
            .execute(params![body.document, resources, id])
            .with_context(|| format!("save rebuilt HTML for message {id}"))?;
    }
    Ok(())
}
