use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, TransactionBehavior};

const SCHEMA_VERSION: i64 = 3;

const INITIAL_SCHEMA: &str = "
    CREATE TABLE folders (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE
    ) STRICT;

    CREATE TABLE messages (
        id INTEGER PRIMARY KEY,
        envelope_sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        recipient_key TEXT NOT NULL,
        received_at INTEGER NOT NULL DEFAULT (unixepoch()),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
        header_sender TEXT,
        subject TEXT NOT NULL DEFAULT '',
        text TEXT,
        html TEXT,
        search_envelope_sender TEXT NOT NULL,
        search_header_sender TEXT NOT NULL DEFAULT '',
        search_subject TEXT NOT NULL DEFAULT '',
        search_body TEXT NOT NULL DEFAULT '',
        is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
        starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
        folder_id INTEGER REFERENCES folders(id),
        trashed INTEGER NOT NULL DEFAULT 0 CHECK (trashed IN (0, 1))
    ) STRICT;

    CREATE TABLE message_sources (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        raw BLOB NOT NULL
    ) STRICT;

    CREATE TABLE attachments (
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        part INTEGER NOT NULL,
        name TEXT NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (message_id, part)
    ) STRICT;

    CREATE INDEX messages_by_folder ON messages (folder_id, id DESC) WHERE trashed = 0;
    CREATE INDEX messages_in_trash ON messages (id DESC) WHERE trashed = 1;
    CREATE INDEX messages_starred ON messages (id DESC) WHERE trashed = 0 AND starred = 1;
    CREATE INDEX messages_by_recipient ON messages (recipient_key, id DESC);
    CREATE INDEX messages_pending ON messages (id) WHERE status = 'pending';
";

const NOTIFICATION_SCHEMA: &str = "
    CREATE TABLE notification_queue (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
        available_at INTEGER NOT NULL DEFAULT (unixepoch()),
        include_preview INTEGER NOT NULL CHECK (include_preview IN (0, 1)),
        preview TEXT
    ) STRICT;

    CREATE INDEX notifications_by_availability ON notification_queue (available_at, message_id);
";

const READER_SCHEMA: &str = "
    ALTER TABLE messages ADD COLUMN external_resources TEXT;

    CREATE TABLE mailbox_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        auto_load_remote_content INTEGER NOT NULL CHECK (auto_load_remote_content IN (0, 1))
    ) STRICT;
    INSERT INTO mailbox_settings (id, auto_load_remote_content) VALUES (1, 0);
";

pub(super) fn initialize(connection: &mut Connection) -> Result<()> {
    let journal_mode = connection
        .pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get::<_, String>(0))
        .context("enable SQLite write-ahead logging")?;
    ensure!(
        journal_mode.eq_ignore_ascii_case("wal"),
        "SQLite selected journal mode {journal_mode}"
    );

    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .context("begin mailbox migration")?;
    let version: i64 = transaction
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .context("read mailbox schema version")?;
    ensure!(
        (0..=SCHEMA_VERSION).contains(&version),
        "Unsupported mailbox schema version {version}"
    );
    if version == 0 {
        transaction
            .execute_batch(INITIAL_SCHEMA)
            .context("create mailbox schema")?;
    }
    if version < 2 {
        transaction
            .execute_batch(NOTIFICATION_SCHEMA)
            .context("create notification queue")?;
    }
    if version < 3 {
        transaction
            .execute_batch(READER_SCHEMA)
            .context("add mailbox reading preferences and external resource lists")?;
    }
    if version != SCHEMA_VERSION {
        transaction
            .pragma_update(None, "user_version", SCHEMA_VERSION)
            .context("set mailbox schema version")?;
    }
    transaction.commit().context("commit mailbox migration")
}
