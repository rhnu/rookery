use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, TransactionBehavior};

const SCHEMA_VERSION: i64 = 1;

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
    match version {
        0 => {
            transaction
                .execute_batch(INITIAL_SCHEMA)
                .context("create mailbox schema")?;
            transaction
                .pragma_update(None, "user_version", SCHEMA_VERSION)
                .context("set mailbox schema version")?;
        }
        SCHEMA_VERSION => {}
        _ => anyhow::bail!("Unsupported mailbox schema version {version}"),
    }
    transaction.commit().context("commit mailbox migration")
}
