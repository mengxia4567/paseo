import type { SchemaModule } from "../database/index.js";

/**
 * User-controlled room text and display fields are JSON encoded, matching the agent message
 * queue: node:sqlite truncates raw TEXT at the first NUL byte and replaces lone surrogates.
 *
 * Messages are never pruned. Deleting a room is the only delete path for room messages.
 */
const SCHEMA_V1 = `
CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  name_json TEXT NOT NULL UNIQUE,
  purpose_json TEXT,
  paused TEXT NOT NULL CHECK (paused IN ('none', 'manual')),
  next_seq INTEGER NOT NULL CHECK (next_seq >= 1),
  human_seen_seq INTEGER NOT NULL DEFAULT 0 CHECK (human_seen_seq >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE room_members (
  room_id TEXT NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  handle_json TEXT NOT NULL,
  handle_key TEXT NOT NULL,
  title_json TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  read_cursor INTEGER NOT NULL DEFAULT 0 CHECK (read_cursor >= 0),
  PRIMARY KEY (room_id, agent_id),
  UNIQUE (room_id, handle_key)
);

CREATE INDEX idx_room_members_agent ON room_members (agent_id);

CREATE TABLE room_messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  author_kind TEXT NOT NULL CHECK (author_kind IN ('human', 'agent', 'system')),
  author_agent_id TEXT,
  author_handle_json TEXT,
  author_title_json TEXT,
  text_json TEXT NOT NULL,
  human_mentioned INTEGER NOT NULL DEFAULT 0 CHECK (human_mentioned IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (room_id, seq)
);

CREATE INDEX idx_room_messages_room_seq ON room_messages (room_id, seq);

CREATE TABLE room_post_idempotency (
  room_id TEXT NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  client_message_id_json TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES room_messages (id) ON DELETE CASCADE,
  PRIMARY KEY (room_id, client_message_id_json)
);

CREATE TABLE room_member_wakes (
  room_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  PRIMARY KEY (room_id, agent_id, seq),
  FOREIGN KEY (room_id, agent_id) REFERENCES room_members (room_id, agent_id) ON DELETE CASCADE
);

CREATE TABLE room_deliveries (
  room_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  delivery_id_json TEXT NOT NULL,
  from_seq INTEGER NOT NULL CHECK (from_seq >= 1),
  through_seq INTEGER NOT NULL CHECK (through_seq >= 1),
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  provenance_json TEXT NOT NULL,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (room_id, agent_id, delivery_id_json),
  FOREIGN KEY (room_id, agent_id) REFERENCES room_members (room_id, agent_id) ON DELETE CASCADE
);

CREATE INDEX idx_room_deliveries_status ON room_deliveries (status);
`;

const SCHEMA_V2 = `
ALTER TABLE rooms ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
ALTER TABLE room_messages ADD COLUMN system_event_json TEXT;
ALTER TABLE room_post_idempotency ADD COLUMN created_at TEXT;
ALTER TABLE room_deliveries ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0);
ALTER TABLE room_deliveries ADD COLUMN next_retry_at TEXT;

UPDATE room_post_idempotency
SET created_at = (
  SELECT created_at FROM room_messages WHERE id = room_post_idempotency.message_id
)
WHERE created_at IS NULL;

CREATE INDEX idx_rooms_list ON rooms (updated_at DESC, created_at DESC, id ASC);
CREATE INDEX idx_room_messages_room_non_system_seq
  ON room_messages (room_id, seq DESC)
  WHERE author_kind IN ('human', 'agent');
CREATE INDEX idx_room_messages_room_system_seq
  ON room_messages (room_id, seq DESC)
  WHERE author_kind = 'system';
CREATE INDEX idx_room_post_idempotency_created_at
  ON room_post_idempotency (created_at);
CREATE INDEX idx_room_deliveries_retry
  ON room_deliveries (status, next_retry_at, room_id, agent_id);
`;

const SCHEMA_V3 = `
ALTER TABLE rooms ADD COLUMN description_json TEXT;
ALTER TABLE rooms ADD COLUMN description_updated_at TEXT;
ALTER TABLE rooms ADD COLUMN description_updated_by_json TEXT;
ALTER TABLE room_members ADD COLUMN role_json TEXT;
ALTER TABLE room_messages ADD COLUMN reply_to_seq INTEGER;
ALTER TABLE room_messages ADD COLUMN delivery_id_json TEXT;

UPDATE rooms SET description_json = purpose_json WHERE description_json IS NULL AND purpose_json IS NOT NULL;

CREATE TABLE room_dispatch_jobs (
  room_id TEXT PRIMARY KEY REFERENCES rooms (id) ON DELETE CASCADE,
  added_agent_ids_json TEXT NOT NULL,
  target_revision INTEGER NOT NULL CHECK (target_revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE room_pending_withdrawals (
  room_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  delivery_id_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (room_id, agent_id, delivery_id_json)
);
`;

export const roomsSchema: SchemaModule = {
  name: "rooms",
  migrations: [
    { up: (sql) => sql.exec(SCHEMA_V1) },
    { up: (sql) => sql.exec(SCHEMA_V2) },
    { up: (sql) => sql.exec(SCHEMA_V3) },
  ],
};
