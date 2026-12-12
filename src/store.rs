mod notifications;
mod processing;
mod schema;

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use crate::mime::ExternalResource;
use anyhow::{Context, Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, ToSql, params};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub(crate) use notifications::{
    MAX_NOTIFICATION_ATTEMPTS, NotificationJob, NotificationMode, NotificationOutcome,
};

const PAGE_SIZE: i64 = 50;
const SUMMARY_COLUMNS: &str = "id, coalesce(header_sender, envelope_sender) AS sender,
    recipient, subject, received_at, is_read, starred,
    CASE WHEN trashed = 1 THEN 'trash'
         WHEN folder_id IS NULL THEN 'inbox'
         ELSE CAST(folder_id AS TEXT) END AS folder, status";

/// Opens short-lived connections to the same SQLite mailbox file.
#[derive(Clone)]
pub struct Store {
    path: PathBuf,
    notification_mode: NotificationMode,
}

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("{0}")]
    InvalidInput(String),
    #[error("{0}")]
    Conflict(String),
}

#[derive(Default, Deserialize)]
pub struct ListQuery {
    pub folder: Option<String>,
    pub q: Option<String>,
    pub recipient: Option<String>,
    pub unread: Option<bool>,
    pub before: Option<i64>,
}

#[derive(Serialize)]
pub struct MessageSummary {
    pub id: i64,
    pub sender: String,
    pub recipient: String,
    pub subject: String,
    pub received_at: i64,
    pub read: bool,
    pub starred: bool,
    pub folder: String,
    pub status: String,
}

#[derive(Serialize)]
pub struct MessageDetail {
    #[serde(flatten)]
    pub summary: MessageSummary,
    pub text: Option<String>,
    pub has_html: bool,
    pub external_resources: Vec<ExternalResource>,
    pub attachments: Vec<AttachmentSummary>,
}

#[derive(Serialize, Deserialize)]
pub struct MailSettings {
    pub auto_load_remote_content: bool,
}

#[derive(Serialize)]
pub struct AttachmentSummary {
    pub part: i64,
    pub name: String,
    pub size: usize,
}

pub struct AttachmentData {
    pub name: String,
    pub data: Vec<u8>,
}

#[derive(Serialize)]
pub struct Folder {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum MessageChange {
    Read { value: bool },
    Star { value: bool },
    Move { folder: String },
    Trash,
    Restore,
}

enum MailboxView {
    Inbox,
    Trash,
    Starred,
    Custom(i64),
}

impl MailboxView {
    fn parse(value: &str) -> Result<Self, StoreError> {
        match value {
            "inbox" => Ok(Self::Inbox),
            "trash" => Ok(Self::Trash),
            "starred" => Ok(Self::Starred),
            _ => value
                .parse::<i64>()
                .ok()
                .filter(|id| *id > 0)
                .map(Self::Custom)
                .ok_or_else(|| StoreError::InvalidInput("Invalid folder".into())),
        }
    }
}

impl Store {
    pub fn open(path: &Path, notification_mode: NotificationMode) -> Result<Self> {
        let path = std::path::absolute(path).context("resolve mailbox database path")?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .with_context(|| format!("create mailbox directory {}", parent.display()))?;
        }

        let mut connection = open_connection(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )?;
        schema::initialize(&mut connection).context("initialize mailbox database")?;
        Ok(Self {
            path,
            notification_mode,
        })
    }

    fn connect(&self) -> Result<Connection> {
        open_connection(&self.path, OpenFlags::SQLITE_OPEN_READ_WRITE)
    }

    pub fn list(&self, query: &ListQuery) -> Result<Vec<MessageSummary>> {
        let view = MailboxView::parse(query.folder.as_deref().unwrap_or("inbox"))?;
        let mut arguments: Vec<&dyn ToSql> = Vec::new();
        let scope = match &view {
            MailboxView::Inbox => "trashed = 0 AND folder_id IS NULL",
            MailboxView::Trash => "trashed = 1",
            MailboxView::Starred => "trashed = 0 AND starred = 1",
            MailboxView::Custom(id) => {
                arguments.push(id);
                "trashed = 0 AND folder_id = ?"
            }
        };

        let mut sql = format!("SELECT {SUMMARY_COLUMNS} FROM messages WHERE {scope}");
        if let Some(before) = &query.before {
            sql.push_str(" AND id < ?");
            arguments.push(before);
        }
        let recipient = query.recipient.as_deref().map(str::to_lowercase);
        if let Some(recipient) = &recipient {
            sql.push_str(" AND recipient_key = ?");
            arguments.push(recipient);
        }
        let read = query.unread.map(|unread| !unread);
        if let Some(read) = &read {
            sql.push_str(" AND is_read = ?");
            arguments.push(read);
        }
        let search = query
            .q
            .as_deref()
            .filter(|q| !q.is_empty())
            .map(str::to_lowercase);
        if let Some(search) = &search {
            sql.push_str(
                " AND (instr(search_envelope_sender, ?) > 0 OR instr(search_header_sender, ?) > 0
                OR instr(search_subject, ?) > 0 OR instr(search_body, ?) > 0)",
            );
            arguments.extend([search as &dyn ToSql; 4]);
        }
        sql.push_str(" ORDER BY id DESC LIMIT ?");
        arguments.push(&PAGE_SIZE);

        let connection = self.connect()?;
        let mut statement = connection
            .prepare(&sql)
            .context("prepare mailbox listing")?;
        statement
            .query_map(arguments.as_slice(), read_summary)
            .context("query mailbox messages")?
            .collect::<rusqlite::Result<_>>()
            .context("read mailbox messages")
    }

    pub fn detail(&self, id: i64) -> Result<Option<MessageDetail>> {
        let mut connection = self.connect()?;
        processing::restore_legacy_html(&connection, id)?;
        // The summary and attachment names must reflect the same committed parse result.
        let transaction = connection
            .transaction()
            .context("begin message detail query")?;
        let (mut detail, resources) = match transaction
            .query_row(
                &format!(
                    "SELECT {SUMMARY_COLUMNS}, text, html IS NOT NULL AS has_html,
                          external_resources FROM messages WHERE id = ?"
                ),
                [id],
                |row| {
                    Ok((
                        MessageDetail {
                            summary: read_summary(row)?,
                            text: row.get("text")?,
                            has_html: row.get("has_html")?,
                            external_resources: Vec::new(),
                            attachments: Vec::new(),
                        },
                        row.get::<_, Option<String>>("external_resources")?,
                    ))
                },
            )
            .optional()
            .with_context(|| format!("read message {id}"))?
        {
            Some(detail) => detail,
            None => return Ok(None),
        };
        if let Some(resources) = resources {
            detail.external_resources = serde_json::from_str(&resources)
                .with_context(|| format!("decode external resource list for message {id}"))?;
        }

        let mut statement = transaction.prepare(
            "SELECT part, name, length(data) FROM attachments WHERE message_id = ? ORDER BY part",
        ).context("prepare attachment listing")?;
        detail.attachments = statement
            .query_map([id], |row| {
                Ok(AttachmentSummary {
                    part: row.get(0)?,
                    name: row.get(1)?,
                    size: row.get::<_, u32>(2)? as usize,
                })
            })
            .with_context(|| format!("query attachments for message {id}"))?
            .collect::<rusqlite::Result<_>>()
            .with_context(|| format!("read attachments for message {id}"))?;
        Ok(Some(detail))
    }

    /// Consult the current mailbox preference in the same read as the document.
    pub fn html_body(&self, id: i64) -> Result<Option<(String, bool)>> {
        let connection = self.connect()?;
        processing::restore_legacy_html(&connection, id)?;
        connection.query_row(
            "SELECT m.html, s.auto_load_remote_content FROM messages m CROSS JOIN mailbox_settings s
             WHERE m.id = ? AND m.status = 'ready' AND m.html IS NOT NULL",
            [id], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().with_context(|| format!("read HTML body for message {id}"))
    }

    pub fn settings(&self) -> Result<MailSettings> {
        self.connect()?
            .query_row(
                "SELECT auto_load_remote_content FROM mailbox_settings WHERE id = 1",
                [],
                |row| {
                    Ok(MailSettings {
                        auto_load_remote_content: row.get(0)?,
                    })
                },
            )
            .context("read mailbox settings")
    }

    pub fn save_settings(&self, settings: MailSettings) -> Result<MailSettings> {
        self.connect()?
            .query_row(
                "UPDATE mailbox_settings SET auto_load_remote_content = ? WHERE id = 1
             RETURNING auto_load_remote_content",
                [settings.auto_load_remote_content],
                |row| {
                    Ok(MailSettings {
                        auto_load_remote_content: row.get(0)?,
                    })
                },
            )
            .context("save mailbox settings")
    }

    pub fn attachment(&self, id: i64, part: i64) -> Result<Option<AttachmentData>> {
        self.connect()?
            .query_row(
                "SELECT name, data FROM attachments WHERE message_id = ? AND part = ?",
                params![id, part],
                |row| {
                    Ok(AttachmentData {
                        name: row.get(0)?,
                        data: row.get(1)?,
                    })
                },
            )
            .optional()
            .with_context(|| format!("read attachment {part} for message {id}"))
    }

    pub fn folders(&self) -> Result<Vec<Folder>> {
        let connection = self.connect()?;
        let mut statement = connection
            .prepare("SELECT id, name FROM folders ORDER BY name_key")
            .context("prepare folder listing")?;
        statement
            .query_map([], |row| {
                Ok(Folder {
                    id: row.get(0)?,
                    name: row.get(1)?,
                })
            })
            .context("query folders")?
            .collect::<rusqlite::Result<_>>()
            .context("read folders")
    }

    pub fn create_folder(&self, name: &str) -> Result<Folder> {
        let name = name.trim();
        if name.is_empty() || name.chars().any(char::is_control) {
            return Err(StoreError::InvalidInput("Enter a valid folder name".into()).into());
        }

        let connection = self.connect()?;
        let created = connection
            .execute(
                "INSERT INTO folders (name, name_key) VALUES (?, ?)
                 ON CONFLICT(name_key) DO NOTHING",
                params![name, name.to_lowercase()],
            )
            .context("create mailbox folder")?;
        if created == 0 {
            return Err(
                StoreError::Conflict("A folder with that name already exists".into()).into(),
            );
        }
        Ok(Folder {
            id: connection.last_insert_rowid(),
            name: name.into(),
        })
    }

    pub fn update(&self, id: i64, change: &MessageChange) -> Result<bool> {
        let connection = self.connect()?;
        let affected = match change {
            MessageChange::Read { value } => connection.execute(
                "UPDATE messages SET is_read = ? WHERE id = ?",
                params![value, id],
            ),
            MessageChange::Star { value } => connection.execute(
                "UPDATE messages SET starred = ? WHERE id = ?",
                params![value, id],
            ),
            MessageChange::Move { folder } => {
                let folder_id = match MailboxView::parse(folder)? {
                    MailboxView::Inbox => None,
                    MailboxView::Custom(id) => Some(id),
                    MailboxView::Trash | MailboxView::Starred => {
                        return Err(
                            StoreError::InvalidInput("Invalid destination folder".into()).into(),
                        );
                    }
                };

                match connection.execute(
                    "UPDATE messages SET folder_id = ?, trashed = 0 WHERE id = ?",
                    params![folder_id, id],
                ) {
                    Err(error)
                        if error.sqlite_extended_error_code()
                            == Some(rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY) =>
                    {
                        return Err(error)
                            .context(StoreError::InvalidInput("Folder does not exist".into()));
                    }
                    result => result,
                }
            }
            MessageChange::Trash => {
                connection.execute("UPDATE messages SET trashed = 1 WHERE id = ?", [id])
            }
            MessageChange::Restore => {
                connection.execute("UPDATE messages SET trashed = 0 WHERE id = ?", [id])
            }
        }
        .with_context(|| format!("update message {id}"))?;
        Ok(affected != 0)
    }
}

fn open_connection(path: &Path, flags: OpenFlags) -> Result<Connection> {
    let connection = Connection::open_with_flags(path, flags)
        .with_context(|| format!("open mailbox database {}", path.display()))?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .context("set SQLite busy timeout")?;
    connection
        .pragma_update(None, "foreign_keys", true)
        .context("enable SQLite foreign keys")?;
    // An acknowledged delivery must survive loss of the process or host.
    connection
        .pragma_update(None, "synchronous", "FULL")
        .context("set SQLite durability")?;
    Ok(connection)
}

fn read_summary(row: &Row<'_>) -> rusqlite::Result<MessageSummary> {
    Ok(MessageSummary {
        id: row.get("id")?,
        sender: row.get("sender")?,
        recipient: row.get("recipient")?,
        subject: row.get("subject")?,
        received_at: row.get("received_at")?,
        read: row.get("is_read")?,
        starred: row.get("starred")?,
        folder: row.get("folder")?,
        status: row.get("status")?,
    })
}
