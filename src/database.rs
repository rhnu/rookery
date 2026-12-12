mod migrations;

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};
use tracing::info;

const SCHEMA_VERSION: i64 = 3;

/// Only startup can create the file or change the schema.
#[derive(Clone)]
pub(crate) struct Database {
    path: PathBuf,
}

impl Database {
    pub(crate) fn prepare(path: &Path) -> Result<Self> {
        let path = std::path::absolute(path).context("resolve mailbox database path")?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .with_context(|| format!("create mailbox directory {}", parent.display()))?;
        }

        let mut connection = open_connection(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )?;
        let journal_mode = connection
            .pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get::<_, String>(0))
            .context("enable SQLite write-ahead logging")?;
        ensure!(
            journal_mode.eq_ignore_ascii_case("wal"),
            "SQLite selected journal mode {journal_mode}"
        );
        prepare_schema(&mut connection)
            .with_context(|| format!("prepare mailbox schema at {}", path.display()))?;
        Ok(Self { path })
    }

    pub(crate) fn connect(&self) -> Result<Connection> {
        open_connection(&self.path, OpenFlags::SQLITE_OPEN_READ_WRITE)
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

/// Read the version under the write lock and commit each step with its version.
fn prepare_schema(connection: &mut Connection) -> Result<()> {
    loop {
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .context("begin mailbox schema transaction")?;
        let version: i64 = transaction
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .context("read mailbox schema version")?;
        let target = match version {
            SCHEMA_VERSION => return Ok(()),
            0 => {
                create_schema(&transaction)?;
                SCHEMA_VERSION
            }
            1 => {
                migrations::v1_to_v2(&transaction).context("upgrade mailbox from v1 to v2")?;
                2
            }
            2 => {
                migrations::v2_to_v3(&transaction).context("upgrade mailbox from v2 to v3")?;
                3
            }
            _ => bail!("Unsupported mailbox schema version {version}"),
        };
        transaction
            .pragma_update(None, "user_version", target)
            .with_context(|| format!("set mailbox schema version to {target}"))?;
        transaction
            .commit()
            .with_context(|| format!("commit mailbox schema version {target}"))?;
        info!(from = version, to = target, "committed mailbox schema");
        if target == SCHEMA_VERSION {
            return Ok(());
        }
    }
}

fn create_schema(transaction: &Transaction<'_>) -> Result<()> {
    // SQLite also reports version zero for unrelated, unversioned databases.
    let occupied: bool = transaction
        .query_row("SELECT EXISTS (SELECT 1 FROM sqlite_schema)", [], |row| {
            row.get(0)
        })
        .context("check for existing database objects")?;
    ensure!(
        !occupied,
        "Cannot initialize a nonempty, unversioned database"
    );
    transaction
        .execute_batch(include_str!("database/schema.sql"))
        .context("create mailbox schema")
}
