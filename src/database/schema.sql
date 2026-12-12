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
    trashed INTEGER NOT NULL DEFAULT 0 CHECK (trashed IN (0, 1)),
    external_resources TEXT NOT NULL DEFAULT '[]'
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

CREATE TABLE notification_queue (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    available_at INTEGER NOT NULL DEFAULT (unixepoch()),
    include_preview INTEGER NOT NULL CHECK (include_preview IN (0, 1)),
    preview TEXT
) STRICT;

CREATE INDEX notifications_by_availability ON notification_queue (available_at, message_id);

CREATE TABLE mailbox_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    auto_load_remote_content INTEGER NOT NULL CHECK (auto_load_remote_content IN (0, 1))
) STRICT;
INSERT INTO mailbox_settings (id, auto_load_remote_content) VALUES (1, 0);
