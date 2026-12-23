import type {
  RoomMember,
  RoomMessage,
  RoomSummary,
  RoomSystemEvent,
} from "@getpaseo/protocol/rooms/types";
import type { DaemonDatabase, ReadSql, WriteSql } from "../../database/index.js";
import { RoomError } from "../errors.js";
import { generateRoomHandle, normalizeRoomHandleKey } from "../handles.js";
import type {
  AddRoomMemberStoreInput,
  ListRoomsStoreInput,
  MarkRoomDeliveryDeliveredInput,
  MarkRoomDeliveryFailedInput,
  PendingRoomWithdrawal,
  PostRoomMessageStoreInput,
  RemoveAgentFromRoomsStoreInput,
  RemoveRoomMemberStoreInput,
  RoomListPage,
  RoomMessagesAfter,
  RoomStore,
  SaveRoomDeliveryInput,
  SetRoomPausedStoreInput,
  UpdateRoomStoreInput,
} from "../store.js";
import type {
  AgentRoomRemovalResult,
  RoomDeliveryCompletion,
  RoomDeliveryRecord,
  RoomDispatchJobRecord,
  RoomMemberChangeResult,
  RoomMemberRecord,
  RoomMessageRecord,
  RoomPauseChangeResult,
  RoomPostResult,
  RoomRecord,
  RoomUnreadBatch,
} from "../types.js";

const ROOM_COLUMNS =
  "id, name_json, purpose_json, description_json, description_updated_at, " +
  "description_updated_by_json, paused, next_seq, human_seen_seq, created_at, updated_at, revision";
const MEMBER_COLUMNS =
  "room_id, agent_id, position, handle_json, handle_key, title_json, role_json, joined_at, read_cursor";
const MESSAGE_COLUMNS =
  "id, room_id, seq, author_kind, author_agent_id, author_handle_json, author_title_json, " +
  "text_json, human_mentioned, system_event_json, reply_to_seq, delivery_id_json, created_at";
const DELIVERY_COLUMNS =
  "room_id, agent_id, delivery_id_json, from_seq, through_seq, status, provenance_json, " +
  "error_json, created_at, updated_at, attempt, next_retry_at";
const MEMBER_COLUMNS_PREFIXED = MEMBER_COLUMNS.replace(/(^|, )([a-z_]+)/g, "$1m.$2");
const MESSAGE_COLUMNS_PREFIXED = MESSAGE_COLUMNS.replace(/(^|, )([a-z_]+)/g, "$1m.$2");
const DELIVERY_COLUMNS_PREFIXED = DELIVERY_COLUMNS.replace(/(^|, )([a-z_]+)/g, "$1d.$2");

export const ROOM_LATEST_NON_SYSTEM_MESSAGE_SQL =
  `SELECT ${MESSAGE_COLUMNS} FROM room_messages ` +
  "WHERE room_id = ? AND author_kind IN ('human', 'agent') ORDER BY seq DESC LIMIT 1";
export const ROOM_LATEST_SYSTEM_MESSAGE_SQL =
  `SELECT ${MESSAGE_COLUMNS} FROM room_messages ` +
  "WHERE room_id = ? AND author_kind = 'system' ORDER BY seq DESC LIMIT 1";

interface RoomRow {
  id: string;
  name_json: string;
  purpose_json: string | null;
  description_json: string | null;
  description_updated_at: string | null;
  description_updated_by_json: string | null;
  paused: "none" | "manual";
  next_seq: number;
  human_seen_seq: number;
  created_at: string;
  updated_at: string;
  revision: number;
}

interface MemberRow {
  room_id: string;
  agent_id: string;
  position: number;
  handle_json: string;
  handle_key: string;
  title_json: string;
  role_json: string | null;
  joined_at: string;
  read_cursor: number;
}

interface MessageRow {
  id: string;
  room_id: string;
  seq: number;
  author_kind: "human" | "agent" | "system";
  author_agent_id: string | null;
  author_handle_json: string | null;
  author_title_json: string | null;
  text_json: string;
  human_mentioned: number;
  system_event_json: string | null;
  reply_to_seq: number | null;
  delivery_id_json: string | null;
  created_at: string;
}

interface DeliveryRow {
  room_id: string;
  agent_id: string;
  delivery_id_json: string;
  from_seq: number;
  through_seq: number;
  status: "pending" | "delivered" | "failed";
  provenance_json: string;
  error_json: string | null;
  created_at: string;
  updated_at: string;
  attempt: number;
  next_retry_at: string | null;
}

function encode(value: string): string {
  return JSON.stringify(value);
}

function decode(value: string): string {
  return JSON.parse(value) as string;
}

function decodeSystemEvent(value: string | null): RoomSystemEvent | undefined {
  return value === null ? undefined : (JSON.parse(value) as RoomSystemEvent);
}

function rowToRoom(row: RoomRow): RoomRecord {
  let description: string | null = null;
  if (row.description_json !== null) {
    description = decode(row.description_json);
  } else if (row.purpose_json !== null) {
    description = decode(row.purpose_json);
  }
  return {
    id: row.id,
    name: decode(row.name_json),
    purpose: row.purpose_json === null ? null : decode(row.purpose_json),
    description,
    descriptionUpdatedAt: row.description_updated_at,
    descriptionUpdatedBy:
      row.description_updated_by_json === null ? null : decode(row.description_updated_by_json),
    paused: row.paused,
    nextSeq: row.next_seq,
    humanSeenSeq: row.human_seen_seq,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision,
  };
}

function rowToMember(row: MemberRow): RoomMemberRecord {
  return {
    roomId: row.room_id,
    agentId: row.agent_id,
    handle: decode(row.handle_json),
    title: decode(row.title_json),
    role: row.role_json === null ? "member" : decode(row.role_json),
    joinedAt: row.joined_at,
    readCursor: row.read_cursor,
  };
}

function rowToMessage(row: MessageRow): RoomMessageRecord {
  const systemEvent = decodeSystemEvent(row.system_event_json);
  if (row.author_kind === "human") {
    return {
      id: row.id,
      roomId: row.room_id,
      seq: row.seq,
      author: { kind: "human" },
      text: decode(row.text_json),
      createdAt: row.created_at,
      humanMentioned: row.human_mentioned === 1,
      ...(systemEvent ? { systemEvent } : {}),
      ...(row.reply_to_seq === null ? {} : { replyToSeq: row.reply_to_seq }),
      ...(row.delivery_id_json === null ? {} : { deliveryId: decode(row.delivery_id_json) }),
    };
  }
  if (row.author_kind === "system") {
    return {
      id: row.id,
      roomId: row.room_id,
      seq: row.seq,
      author: { kind: "system" },
      text: decode(row.text_json),
      createdAt: row.created_at,
      humanMentioned: false,
      ...(systemEvent ? { systemEvent } : {}),
      ...(row.reply_to_seq === null ? {} : { replyToSeq: row.reply_to_seq }),
      ...(row.delivery_id_json === null ? {} : { deliveryId: decode(row.delivery_id_json) }),
    };
  }
  if (
    row.author_agent_id === null ||
    row.author_handle_json === null ||
    row.author_title_json === null
  ) {
    throw new Error(`Room message ${row.id} is missing its agent author fields`);
  }
  return {
    id: row.id,
    roomId: row.room_id,
    seq: row.seq,
    author: {
      kind: "agent",
      agentId: row.author_agent_id,
      handle: decode(row.author_handle_json),
      title: decode(row.author_title_json),
    },
    text: decode(row.text_json),
    createdAt: row.created_at,
    humanMentioned: row.human_mentioned === 1,
    ...(systemEvent ? { systemEvent } : {}),
    ...(row.reply_to_seq === null ? {} : { replyToSeq: row.reply_to_seq }),
    ...(row.delivery_id_json === null ? {} : { deliveryId: decode(row.delivery_id_json) }),
  };
}

function storedMessageToProtocol(record: RoomMessageRecord): RoomMessage {
  return {
    id: record.id,
    roomId: record.roomId,
    seq: record.seq,
    author: record.author,
    text: record.text,
    createdAt: record.createdAt,
    ...(record.systemEvent ? { systemEvent: record.systemEvent } : {}),
    ...(record.replyToSeq === undefined ? {} : { replyToSeq: record.replyToSeq }),
    ...(record.deliveryId === undefined ? {} : { deliveryId: record.deliveryId }),
  };
}

function memberToProtocol(member: RoomMemberRecord): RoomMember {
  return {
    agentId: member.agentId,
    handle: member.handle,
    title: member.title,
    joinedAt: member.joinedAt,
    ...(member.role && member.role !== "member" ? { role: member.role } : {}),
  };
}

function rowToDelivery(row: DeliveryRow): RoomDeliveryRecord {
  return {
    roomId: row.room_id,
    agentId: row.agent_id,
    deliveryId: decode(row.delivery_id_json),
    fromSeq: row.from_seq,
    throughSeq: row.through_seq,
    status: row.status,
    provenance: JSON.parse(row.provenance_json) as RoomDeliveryRecord["provenance"],
    error: row.error_json === null ? null : decode(row.error_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    attempt: row.attempt,
    nextRetryAt: row.next_retry_at,
  };
}

function readRoomRow(sql: ReadSql, roomId: string): RoomRow | undefined {
  return sql.get<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM rooms WHERE id = ?`, roomId);
}

function readMemberRows(sql: ReadSql, roomId: string): MemberRow[] {
  return sql.all<MemberRow>(
    `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? ORDER BY position ASC`,
    roomId,
  );
}

function readMembers(sql: ReadSql, roomId: string): RoomMemberRecord[] {
  return readMemberRows(sql, roomId).map(rowToMember);
}

function readLastMessage(sql: ReadSql, roomId: string): RoomMessageRecord | null {
  const nonSystem = sql.get<MessageRow>(ROOM_LATEST_NON_SYSTEM_MESSAGE_SQL, roomId);
  if (nonSystem) return rowToMessage(nonSystem);
  const system = sql.get<MessageRow>(ROOM_LATEST_SYSTEM_MESSAGE_SQL, roomId);
  return system ? rowToMessage(system) : null;
}

function readUnreadMentionCount(sql: ReadSql, row: RoomRow): number {
  const count = sql.get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM room_messages " +
      "WHERE room_id = ? AND seq > ? AND human_mentioned = 1",
    row.id,
    row.human_seen_seq,
  );
  return count?.count ?? 0;
}

function readSummary(sql: ReadSql, roomRow: RoomRow): RoomSummary {
  const last = readLastMessage(sql, roomRow.id);
  return {
    id: roomRow.id,
    name: decode(roomRow.name_json),
    purpose: roomRow.purpose_json === null ? null : decode(roomRow.purpose_json),
    description: rowToRoom(roomRow).description,
    ...(roomRow.description_updated_at
      ? { descriptionUpdatedAt: roomRow.description_updated_at }
      : {}),
    ...(roomRow.description_updated_by_json
      ? { descriptionUpdatedBy: decode(roomRow.description_updated_by_json) }
      : {}),
    paused: roomRow.paused,
    members: readMembers(sql, roomRow.id).map(memberToProtocol),
    unreadMentionCount: readUnreadMentionCount(sql, roomRow),
    lastMessage: last ? storedMessageToProtocol(last) : null,
    createdAt: roomRow.created_at,
    updatedAt: roomRow.updated_at,
    revision: roomRow.revision,
  };
}

function readSummaryForId(sql: ReadSql, roomId: string): RoomSummary | null {
  const row = readRoomRow(sql, roomId);
  return row ? readSummary(sql, row) : null;
}

function readSummariesBatch(sql: ReadSql, roomRows: readonly RoomRow[]): RoomSummary[] {
  if (roomRows.length === 0) return [];
  const ids = roomRows.map((row) => row.id);
  const idsJson = JSON.stringify(ids);
  const membersByRoom = new Map<string, MemberRow[]>();
  const mentionCounts = new Map<string, number>();
  const lastByRoom = new Map<string, MessageRow>();

  for (const row of sql.all<MemberRow>(
    `SELECT ${MEMBER_COLUMNS} FROM room_members ` +
      "WHERE room_id IN (SELECT value FROM json_each(?)) ORDER BY room_id ASC, position ASC",
    idsJson,
  )) {
    const members = membersByRoom.get(row.room_id) ?? [];
    members.push(row);
    membersByRoom.set(row.room_id, members);
  }
  for (const row of sql.all<{ room_id: string; count: number }>(
    "SELECT m.room_id AS room_id, COUNT(*) AS count FROM room_messages m " +
      "JOIN rooms r ON r.id = m.room_id " +
      "WHERE m.room_id IN (SELECT value FROM json_each(?)) " +
      "AND m.human_mentioned = 1 AND m.seq > r.human_seen_seq GROUP BY m.room_id",
    idsJson,
  )) {
    mentionCounts.set(row.room_id, row.count);
  }
  for (const row of sql.all<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS_PREFIXED} FROM room_messages m ` +
      "WHERE m.room_id IN (SELECT value FROM json_each(?)) " +
      "AND m.author_kind IN ('human', 'agent') AND m.seq = (" +
      "SELECT MAX(m2.seq) FROM room_messages m2 WHERE m2.room_id = m.room_id " +
      "AND m2.author_kind IN ('human', 'agent'))",
    idsJson,
  )) {
    lastByRoom.set(row.room_id, row);
  }

  const missingSystemIds = roomRows.filter((row) => !lastByRoom.has(row.id)).map((row) => row.id);
  if (missingSystemIds.length > 0) {
    for (const row of sql.all<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS_PREFIXED} FROM room_messages m ` +
        "WHERE m.room_id IN (SELECT value FROM json_each(?)) " +
        "AND m.author_kind = 'system' AND m.seq = (" +
        "SELECT MAX(m2.seq) FROM room_messages m2 WHERE m2.room_id = m.room_id " +
        "AND m2.author_kind = 'system')",
      JSON.stringify(missingSystemIds),
    )) {
      lastByRoom.set(row.room_id, row);
    }
  }

  return roomRows.map((row) => {
    const last = lastByRoom.get(row.id);
    return {
      id: row.id,
      name: decode(row.name_json),
      purpose: row.purpose_json === null ? null : decode(row.purpose_json),
      description: rowToRoom(row).description,
      ...(row.description_updated_at ? { descriptionUpdatedAt: row.description_updated_at } : {}),
      ...(row.description_updated_by_json
        ? { descriptionUpdatedBy: decode(row.description_updated_by_json) }
        : {}),
      paused: row.paused,
      members: (membersByRoom.get(row.id) ?? []).map((member) =>
        memberToProtocol(rowToMember(member)),
      ),
      unreadMentionCount: mentionCounts.get(row.id) ?? 0,
      lastMessage: last ? storedMessageToProtocol(rowToMessage(last)) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      revision: row.revision,
    };
  });
}

interface RoomListCursor {
  updatedAt: string;
  createdAt: string;
  id: string;
}

function encodeRoomListCursor(row: RoomRow): string {
  return `v1:${Buffer.from(
    JSON.stringify({ u: row.updated_at, c: row.created_at, i: row.id }),
  ).toString("base64url")}`;
}

function decodeRoomListCursor(cursor: string): RoomListCursor {
  if (!cursor.startsWith("v1:")) {
    throw new RoomError("invalid_input", "Invalid room list cursor");
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor.slice(3), "base64url").toString("utf8"),
    ) as Partial<{ u: unknown; c: unknown; i: unknown }>;
    if (
      typeof parsed.u !== "string" ||
      typeof parsed.c !== "string" ||
      typeof parsed.i !== "string" ||
      parsed.u.length === 0 ||
      parsed.c.length === 0 ||
      parsed.i.length === 0
    ) {
      throw new Error("invalid cursor fields");
    }
    return { updatedAt: parsed.u, createdAt: parsed.c, id: parsed.i };
  } catch {
    throw new RoomError("invalid_input", "Invalid room list cursor");
  }
}

function readRoomListPage(sql: ReadSql, input: ListRoomsStoreInput): RoomListPage {
  const cursor = input.cursor === undefined ? null : decodeRoomListCursor(input.cursor);
  const where = cursor
    ? "WHERE updated_at < ? OR (" +
      "updated_at = ? AND (created_at < ? OR (created_at = ? AND id > ?)))"
    : "";
  const params: Array<string | number> = cursor
    ? [cursor.updatedAt, cursor.updatedAt, cursor.createdAt, cursor.createdAt, cursor.id]
    : [];
  if (input.limit !== undefined) params.push(input.limit + 1);
  const rows = sql.all<RoomRow>(
    `SELECT ${ROOM_COLUMNS} FROM rooms ${where} ` +
      "ORDER BY updated_at DESC, created_at DESC, id ASC" +
      (input.limit === undefined ? "" : " LIMIT ?"),
    ...params,
  );
  let nextCursor: string | null = null;
  if (input.limit !== undefined && rows.length > input.limit) {
    rows.pop();
    const last = rows.at(-1);
    if (last) nextCursor = encodeRoomListCursor(last);
  }
  return { rooms: readSummariesBatch(sql, rows), nextCursor };
}

function nextPosition(sql: ReadSql, roomId: string): number {
  const row = sql.get<{ position: number | null }>(
    "SELECT MAX(position) AS position FROM room_members WHERE room_id = ?",
    roomId,
  );
  return (row?.position ?? -1) + 1;
}

function insertMessage(
  sql: WriteSql,
  input: {
    id: string;
    roomId: string;
    seq: number;
    author:
      | { kind: "human" }
      | { kind: "agent"; agentId: string; handle: string; title: string }
      | { kind: "system" };
    text: string;
    humanMentioned?: boolean;
    systemEvent?: RoomSystemEvent;
    replyToSeq?: number;
    deliveryId?: string;
    createdAt: string;
  },
): void {
  const agent = input.author.kind === "agent" ? input.author : null;
  sql.run(
    `INSERT INTO room_messages (${MESSAGE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    input.roomId,
    input.seq,
    input.author.kind,
    agent?.agentId ?? null,
    agent ? encode(agent.handle) : null,
    agent ? encode(agent.title) : null,
    encode(input.text),
    input.humanMentioned ? 1 : 0,
    input.systemEvent ? JSON.stringify(input.systemEvent) : null,
    input.replyToSeq ?? null,
    input.deliveryId === undefined ? null : encode(input.deliveryId),
    input.createdAt,
  );
}

function insertSystemMessage(
  sql: WriteSql,
  input: {
    id: string;
    roomId: string;
    seq: number;
    text: string;
    systemEvent: RoomSystemEvent;
    createdAt: string;
  },
): RoomMessageRecord {
  insertMessage(sql, {
    id: input.id,
    roomId: input.roomId,
    seq: input.seq,
    author: { kind: "system" },
    text: input.text,
    systemEvent: input.systemEvent,
    createdAt: input.createdAt,
  });
  return {
    id: input.id,
    roomId: input.roomId,
    seq: input.seq,
    author: { kind: "system" },
    text: input.text,
    createdAt: input.createdAt,
    humanMentioned: false,
    systemEvent: input.systemEvent,
  };
}

function readMessagePage(
  sql: ReadSql,
  roomId: string,
  input: { beforeSeq?: number; limit?: number },
): { messages: RoomMessage[]; hasEarlierMessages: boolean; earlierCount: number } {
  const where = input.beforeSeq === undefined ? "room_id = ?" : "room_id = ? AND seq < ?";
  const params: Array<string | number> = [roomId];
  if (input.beforeSeq !== undefined) params.push(input.beforeSeq);

  const rows =
    input.limit === undefined
      ? sql.all<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS} FROM room_messages WHERE ${where} ORDER BY seq ASC`,
          ...params,
        )
      : sql
          .all<MessageRow>(
            `SELECT ${MESSAGE_COLUMNS} FROM room_messages WHERE ${where} ORDER BY seq DESC LIMIT ?`,
            ...params,
            input.limit,
          )
          .toReversed();

  const earliest = rows[0]?.seq;
  const earlierCount = earliest === undefined ? 0 : earliest - 1;
  return {
    messages: rows.map((row) => storedMessageToProtocol(rowToMessage(row))),
    hasEarlierMessages: earlierCount > 0,
    earlierCount,
  };
}

function readRoomMessagesAfter(
  sql: ReadSql,
  roomId: string,
  afterSeq: number,
  limit?: number,
): RoomMessagesAfter | null {
  if (!readRoomRow(sql, roomId)) return null;
  const rows =
    limit === undefined
      ? sql.all<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS} FROM room_messages ` +
            "WHERE room_id = ? AND seq > ? ORDER BY seq ASC",
          roomId,
          afterSeq,
        )
      : sql.all<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS} FROM room_messages ` +
            "WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
          roomId,
          afterSeq,
          limit + 1,
        );
  const hasMore = limit !== undefined && rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    messages: page.map((row) => storedMessageToProtocol(rowToMessage(row))),
    hasMore,
  };
}

function insertRoomWakes(
  sql: WriteSql,
  roomId: string,
  seq: number,
  agentIds: readonly string[],
  excludeAgentId?: string,
): void {
  for (const agentId of new Set(agentIds)) {
    if (agentId === excludeAgentId) continue;
    const member = sql.get<{ present: number }>(
      "SELECT 1 AS present FROM room_members WHERE room_id = ? AND agent_id = ?",
      roomId,
      agentId,
    );
    if (!member) continue;
    sql.run(
      "INSERT OR IGNORE INTO room_member_wakes (room_id, agent_id, seq) VALUES (?, ?, ?)",
      roomId,
      agentId,
      seq,
    );
  }
}

function readPendingDeliveries(
  sql: ReadSql,
  roomId: string,
  agentId?: string,
): Array<{ agentId: string; deliveryId: string }> {
  const rows =
    agentId === undefined
      ? sql.all<{ agent_id: string; delivery_id_json: string }>(
          "SELECT agent_id, delivery_id_json FROM room_deliveries " +
            "WHERE room_id = ? AND status = 'pending'",
          roomId,
        )
      : sql.all<{ agent_id: string; delivery_id_json: string }>(
          "SELECT agent_id, delivery_id_json FROM room_deliveries " +
            "WHERE room_id = ? AND agent_id = ? AND status = 'pending'",
          roomId,
          agentId,
        );
  return rows.map((row) => ({ agentId: row.agent_id, deliveryId: decode(row.delivery_id_json) }));
}

function enqueueDispatchJob(
  sql: WriteSql,
  input: {
    roomId: string;
    agentIds: readonly string[];
    targetRevision: number;
    createdAt: string;
  },
): void {
  if (input.agentIds.length === 0) return;
  const existing = sql.get<{ added_agent_ids_json: string }>(
    "SELECT added_agent_ids_json FROM room_dispatch_jobs WHERE room_id = ?",
    input.roomId,
  );
  const merged = new Set<string>(
    existing ? (JSON.parse(existing.added_agent_ids_json) as string[]) : [],
  );
  for (const agentId of input.agentIds) merged.add(agentId);
  sql.run(
    "INSERT INTO room_dispatch_jobs " +
      "(room_id, added_agent_ids_json, target_revision, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?) ON CONFLICT(room_id) DO UPDATE SET " +
      "added_agent_ids_json = excluded.added_agent_ids_json, " +
      "target_revision = excluded.target_revision, updated_at = excluded.updated_at",
    input.roomId,
    JSON.stringify([...merged]),
    input.targetRevision,
    input.createdAt,
    input.createdAt,
  );
}

function recordPendingWithdrawals(
  sql: WriteSql,
  roomId: string,
  deliveries: readonly { agentId: string; deliveryId: string }[],
  createdAt: string,
): void {
  for (const delivery of deliveries) {
    sql.run(
      "INSERT OR IGNORE INTO room_pending_withdrawals " +
        "(room_id, agent_id, delivery_id_json, created_at) VALUES (?, ?, ?, ?)",
      roomId,
      delivery.agentId,
      encode(delivery.deliveryId),
      createdAt,
    );
  }
}

export function createSqliteRoomStore(database: DaemonDatabase): RoomStore {
  return {
    createRoom(input) {
      return database.write((sql) => {
        const conflict = sql.get<{ present: number }>(
          "SELECT 1 AS present FROM rooms WHERE name_json = ?",
          encode(input.name),
        );
        if (conflict) {
          throw new RoomError("room_name_conflict", `Room name already exists: ${input.name}`);
        }

        const initialDescription =
          input.description === undefined ? input.purpose : (input.description ?? input.purpose);
        sql.run(
          "INSERT INTO rooms (id, name_json, purpose_json, description_json, " +
            "description_updated_at, description_updated_by_json, paused, next_seq, human_seen_seq, " +
            "created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, 'none', 2, 0, ?, ?, 1)",
          input.id,
          encode(input.name),
          initialDescription === null ? null : encode(initialDescription),
          initialDescription === null ? null : encode(initialDescription),
          input.descriptionUpdatedAt ?? null,
          input.descriptionUpdatedBy === undefined || input.descriptionUpdatedBy === null
            ? null
            : encode(input.descriptionUpdatedBy),
          input.createdAt,
          input.createdAt,
        );

        const handles: string[] = [];
        for (const [position, member] of input.members.entries()) {
          const handle = generateRoomHandle({
            agentId: member.agentId,
            title: member.title,
            existingHandles: handles,
            ...(member.role === "dispatch" ? { preferredHandle: "dispatch" } : {}),
          });
          handles.push(handle);
          sql.run(
            "INSERT INTO room_members (room_id, agent_id, position, handle_json, handle_key, " +
              "title_json, role_json, joined_at, read_cursor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
            input.id,
            member.agentId,
            position,
            encode(handle),
            normalizeRoomHandleKey(handle),
            encode(member.title),
            encode(member.role ?? "member"),
            input.createdAt,
          );
        }

        const text =
          handles.length === 0
            ? "Room created."
            : `Room created with ${handles.map((handle) => `@${handle}`).join(", ")}.`;
        const message = insertSystemMessage(sql, {
          id: input.creationMessageId,
          roomId: input.id,
          seq: 1,
          text,
          systemEvent: {
            code: "room_created",
            ...(handles.length > 0
              ? { params: { handles: handles.map((handle) => `@${handle}`).join(", ") } }
              : {}),
          },
          createdAt: input.createdAt,
        });
        const room = readRoomRow(sql, input.id);
        if (!room) throw new RoomError("room_not_found", `Room not found: ${input.id}`);
        enqueueDispatchJob(sql, {
          roomId: input.id,
          agentIds: input.dispatchAnalysisAgentIds ?? [],
          targetRevision: room.revision,
          createdAt: input.createdAt,
        });
        const summary = readSummary(sql, room);
        return {
          detail: {
            ...summary,
            messages: [storedMessageToProtocol(message)],
            hasEarlierMessages: false,
            earlierCount: 0,
          },
          message: storedMessageToProtocol(message),
        };
      });
    },

    listRooms() {
      return database.read((sql) => readRoomListPage(sql, {}).rooms);
    },

    listRoomsPage(input) {
      return database.read((sql) => readRoomListPage(sql, input));
    },

    inspectRoom(input) {
      return database.read((sql) => {
        const row = readRoomRow(sql, input.roomId);
        if (!row) return null;
        const summary = readSummary(sql, row);
        const page = readMessagePage(sql, input.roomId, input);
        return { ...summary, ...page };
      });
    },

    readMessagesAfter(input) {
      return database.read((sql) =>
        readRoomMessagesAfter(sql, input.roomId, input.afterSeq, input.limit),
      );
    },

    getRoom(roomId) {
      return database.read((sql) => {
        const row = readRoomRow(sql, roomId);
        return row ? rowToRoom(row) : null;
      });
    },

    getRoomSummary(roomId) {
      return database.read((sql) => readSummaryForId(sql, roomId));
    },

    listMembers(roomId) {
      return database.read((sql) => (readRoomRow(sql, roomId) ? readMembers(sql, roomId) : null));
    },

    listRoomIdsForAgent(agentId) {
      return database.read((sql) =>
        sql
          .all<{ room_id: string }>(
            "SELECT room_id FROM room_members WHERE agent_id = ? " +
              "ORDER BY joined_at ASC, room_id ASC",
            agentId,
          )
          .map((row) => row.room_id),
      );
    },

    getMember(roomId, agentId) {
      return database.read((sql) => {
        const row = sql.get<MemberRow>(
          `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? AND agent_id = ?`,
          roomId,
          agentId,
        );
        return row ? rowToMember(row) : null;
      });
    },

    postRoomMessage(input: PostRoomMessageStoreInput) {
      return database.write((sql): RoomPostResult | null => {
        const roomRow = readRoomRow(sql, input.roomId);
        if (!roomRow) return null;

        if (input.clientMessageId !== undefined) {
          const existing = sql.get<{ message_id: string }>(
            "SELECT message_id FROM room_post_idempotency " +
              "WHERE room_id = ? AND client_message_id_json = ?",
            input.roomId,
            encode(input.clientMessageId),
          );
          if (existing) {
            const row = sql.get<MessageRow>(
              `SELECT ${MESSAGE_COLUMNS} FROM room_messages WHERE id = ?`,
              existing.message_id,
            );
            if (!row) throw new Error(`Room message ${existing.message_id} no longer exists`);
            return {
              created: false,
              message: storedMessageToProtocol(rowToMessage(row)),
              room: readSummary(sql, roomRow),
            };
          }
        }

        const seq = roomRow.next_seq;
        sql.run(
          "UPDATE rooms SET next_seq = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
          seq + 1,
          input.createdAt,
          input.roomId,
        );
        insertMessage(sql, {
          id: input.messageId,
          roomId: input.roomId,
          seq,
          author: input.author,
          text: input.text,
          humanMentioned: input.humanMentioned,
          ...(input.replyToSeq !== undefined ? { replyToSeq: input.replyToSeq } : {}),
          ...(input.deliveryId !== undefined ? { deliveryId: input.deliveryId } : {}),
          createdAt: input.createdAt,
        });
        if (input.clientMessageId !== undefined) {
          sql.run(
            "INSERT INTO room_post_idempotency " +
              "(room_id, client_message_id_json, message_id, created_at) VALUES (?, ?, ?, ?)",
            input.roomId,
            encode(input.clientMessageId),
            input.messageId,
            input.createdAt,
          );
        }
        insertRoomWakes(
          sql,
          input.roomId,
          seq,
          input.targetAgentIds,
          input.author.kind === "agent" ? input.author.agentId : undefined,
        );

        const updatedRoom = readRoomRow(sql, input.roomId);
        if (!updatedRoom) throw new Error(`Room ${input.roomId} disappeared after message insert`);
        const messageRow = sql.get<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS} FROM room_messages WHERE id = ?`,
          input.messageId,
        );
        if (!messageRow) throw new Error(`Room message ${input.messageId} was not persisted`);
        return {
          created: true,
          message: storedMessageToProtocol(rowToMessage(messageRow)),
          room: readSummary(sql, updatedRoom),
        };
      });
    },

    addMember(input: AddRoomMemberStoreInput) {
      return database.write((sql): RoomMemberChangeResult | null => {
        const roomRow = readRoomRow(sql, input.roomId);
        if (!roomRow) return null;
        const existingMember = sql.get<MemberRow>(
          `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? AND agent_id = ?`,
          input.roomId,
          input.agentId,
        );
        if (existingMember) {
          return {
            changed: false,
            room: readSummary(sql, roomRow),
            members: readMembers(sql, input.roomId).map(memberToProtocol),
            message: null,
            pendingDeliveries: [],
          };
        }

        const existingHandles = readMembers(sql, input.roomId).map((member) => member.handle);
        const handle = generateRoomHandle({
          agentId: input.agentId,
          title: input.title,
          existingHandles,
          ...(input.role === "dispatch" ? { preferredHandle: "dispatch" } : {}),
        });
        const seq = roomRow.next_seq;
        sql.run(
          "INSERT INTO room_members (room_id, agent_id, position, handle_json, handle_key, " +
            "title_json, role_json, joined_at, read_cursor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          input.roomId,
          input.agentId,
          nextPosition(sql, input.roomId),
          encode(handle),
          normalizeRoomHandleKey(handle),
          encode(input.title),
          encode(input.role ?? "member"),
          input.createdAt,
          seq,
        );
        const message = insertSystemMessage(sql, {
          id: input.messageId,
          roomId: input.roomId,
          seq,
          text: `@${handle} joined the room.`,
          systemEvent: {
            code: "member_joined",
            params: { handle, agentId: input.agentId },
          },
          createdAt: input.createdAt,
        });
        sql.run(
          "UPDATE rooms SET next_seq = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
          seq + 1,
          input.createdAt,
          input.roomId,
        );
        const updated = readRoomRow(sql, input.roomId);
        if (!updated) throw new Error(`Room ${input.roomId} disappeared after adding a member`);
        if (input.enqueueDispatchAnalysis && (input.role ?? "member") !== "dispatch") {
          enqueueDispatchJob(sql, {
            roomId: input.roomId,
            agentIds: [input.agentId],
            targetRevision: updated.revision,
            createdAt: input.createdAt,
          });
        }
        return {
          changed: true,
          room: readSummary(sql, updated),
          members: readMembers(sql, input.roomId).map(memberToProtocol),
          message: storedMessageToProtocol(message),
          pendingDeliveries: [],
          addedAgentIds: [input.agentId],
        };
      });
    },

    removeMember(input: RemoveRoomMemberStoreInput) {
      return database.write((sql): RoomMemberChangeResult | null => {
        const roomRow = readRoomRow(sql, input.roomId);
        if (!roomRow) return null;
        const member = sql.get<MemberRow>(
          `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? AND agent_id = ?`,
          input.roomId,
          input.agentId,
        );
        if (!member) {
          return {
            changed: false,
            room: readSummary(sql, roomRow),
            members: readMembers(sql, input.roomId).map(memberToProtocol),
            message: null,
            pendingDeliveries: [],
          };
        }
        const handle = decode(member.handle_json);
        const pendingDeliveries = readPendingDeliveries(sql, input.roomId, input.agentId);
        recordPendingWithdrawals(sql, input.roomId, pendingDeliveries, input.createdAt);
        sql.run(
          "DELETE FROM room_members WHERE room_id = ? AND agent_id = ?",
          input.roomId,
          input.agentId,
        );
        const seq = roomRow.next_seq;
        const message = insertSystemMessage(sql, {
          id: input.messageId,
          roomId: input.roomId,
          seq,
          text: `@${handle} left the room.`,
          systemEvent: {
            code: "member_left",
            params: { handle, agentId: input.agentId },
          },
          createdAt: input.createdAt,
        });
        sql.run(
          "UPDATE rooms SET next_seq = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
          seq + 1,
          input.createdAt,
          input.roomId,
        );
        const updated = readRoomRow(sql, input.roomId);
        if (!updated) throw new Error(`Room ${input.roomId} disappeared after removing a member`);
        return {
          changed: true,
          room: readSummary(sql, updated),
          members: readMembers(sql, input.roomId).map(memberToProtocol),
          message: storedMessageToProtocol(message),
          pendingDeliveries,
          removedAgentIds: [input.agentId],
        };
      });
    },

    updateRoom(input: UpdateRoomStoreInput): RoomSummary | null {
      return database.write((sql) => {
        const roomRow = readRoomRow(sql, input.roomId);
        if (!roomRow) return null;
        if (input.expectedRevision !== undefined && input.expectedRevision !== roomRow.revision) {
          throw new RoomError(
            "room_revision_conflict",
            `Room ${input.roomId} changed before this edit was saved`,
          );
        }
        if (input.name !== undefined) {
          const conflict = sql.get<{ id: string }>(
            "SELECT id FROM rooms WHERE name_json = ? AND id <> ?",
            encode(input.name),
            input.roomId,
          );
          if (conflict) {
            throw new RoomError("room_name_conflict", `Room name already exists: ${input.name}`);
          }
        }
        if (input.name === undefined && input.description === undefined) {
          return readSummary(sql, roomRow);
        }
        const nextDescription = input.description;
        const descriptionChanged = nextDescription !== undefined;
        let descriptionJson = roomRow.description_json;
        let purposeJson = roomRow.purpose_json;
        let descriptionUpdatedAt = roomRow.description_updated_at;
        let descriptionUpdatedByJson = roomRow.description_updated_by_json;
        if (descriptionChanged) {
          if (nextDescription === null) {
            descriptionJson = null;
            purposeJson = null;
          } else {
            const encoded = encode(nextDescription);
            descriptionJson = encoded;
            purposeJson = encoded;
          }
          descriptionUpdatedAt = input.updatedAt;
          descriptionUpdatedByJson =
            input.updatedBy === undefined || input.updatedBy === null
              ? null
              : encode(input.updatedBy);
        }
        sql.run(
          "UPDATE rooms SET name_json = ?, purpose_json = ?, description_json = ?, " +
            "description_updated_at = ?, description_updated_by_json = ?, updated_at = ?, " +
            "revision = revision + 1 WHERE id = ?",
          input.name === undefined ? roomRow.name_json : encode(input.name),
          purposeJson,
          descriptionJson,
          descriptionUpdatedAt,
          descriptionUpdatedByJson,
          input.updatedAt,
          input.roomId,
        );
        return readSummaryForId(sql, input.roomId);
      });
    },

    setPaused(input: SetRoomPausedStoreInput) {
      return database.write((sql): RoomPauseChangeResult | null => {
        const roomRow = readRoomRow(sql, input.roomId);
        if (!roomRow) return null;
        const wasPaused = roomRow.paused === "manual";
        if (wasPaused === input.paused) {
          return {
            changed: false,
            room: readSummary(sql, roomRow),
            message: null,
            wasPaused,
          };
        }
        const seq = roomRow.next_seq;
        const message = insertSystemMessage(sql, {
          id: input.messageId,
          roomId: input.roomId,
          seq,
          text: input.paused ? "Room paused." : "Room resumed.",
          systemEvent: { code: input.paused ? "room_paused" : "room_resumed" },
          createdAt: input.createdAt,
        });
        sql.run(
          "UPDATE rooms SET paused = ?, next_seq = ?, updated_at = ?, " +
            "revision = revision + 1 WHERE id = ?",
          input.paused ? "manual" : "none",
          seq + 1,
          input.createdAt,
          input.roomId,
        );
        const updated = readRoomRow(sql, input.roomId);
        if (!updated) throw new Error(`Room ${input.roomId} disappeared after pause update`);
        return {
          changed: true,
          room: readSummary(sql, updated),
          message: storedMessageToProtocol(message),
          wasPaused,
        };
      });
    },

    markSeen(input) {
      return database.write((sql): RoomSummary | null => {
        const roomRow = readRoomRow(sql, input.roomId);
        if (!roomRow) return null;
        const latestSeq = roomRow.next_seq - 1;
        const requested = input.seq ?? latestSeq;
        const nextSeen = Math.max(roomRow.human_seen_seq, Math.min(requested, latestSeq));
        if (nextSeen !== roomRow.human_seen_seq) {
          sql.run(
            "UPDATE rooms SET human_seen_seq = ?, revision = revision + 1 WHERE id = ?",
            nextSeen,
            input.roomId,
          );
        }
        return readSummaryForId(sql, input.roomId);
      });
    },

    deleteRoom(roomId) {
      return database.write((sql) => {
        const roomRow = readRoomRow(sql, roomId);
        if (!roomRow) return null;
        const pendingDeliveries = readPendingDeliveries(sql, roomId);
        recordPendingWithdrawals(sql, roomId, pendingDeliveries, new Date().toISOString());
        const memberAgentIds = sql
          .all<{ agent_id: string }>(
            "SELECT agent_id FROM room_members WHERE room_id = ? ORDER BY position ASC",
            roomId,
          )
          .map((row) => row.agent_id);
        sql.run("DELETE FROM rooms WHERE id = ?", roomId);
        return { roomId, pendingDeliveries, memberAgentIds };
      });
    },

    listUnreadMessages(roomId, agentId, limit): RoomUnreadBatch | null {
      return database.read((sql) => {
        const roomRow = readRoomRow(sql, roomId);
        if (!roomRow) return null;
        const memberRow = sql.get<MemberRow>(
          `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? AND agent_id = ?`,
          roomId,
          agentId,
        );
        if (!memberRow) return null;
        const rows =
          limit === undefined
            ? sql.all<MessageRow>(
                `SELECT ${MESSAGE_COLUMNS} FROM room_messages ` +
                  "WHERE room_id = ? AND seq > ? AND author_kind IN ('human', 'agent') " +
                  "ORDER BY seq ASC",
                roomId,
                memberRow.read_cursor,
              )
            : sql.all<MessageRow>(
                `SELECT ${MESSAGE_COLUMNS} FROM room_messages ` +
                  "WHERE room_id = ? AND seq > ? AND author_kind IN ('human', 'agent') " +
                  "ORDER BY seq ASC LIMIT ?",
                roomId,
                memberRow.read_cursor,
                limit + 1,
              );
        const hasMore = limit !== undefined && rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        return {
          room: rowToRoom(roomRow),
          member: rowToMember(memberRow),
          messages: page.map((row) => storedMessageToProtocol(rowToMessage(row))),
          hasMore,
        };
      });
    },

    markUnreadMembersForWake(roomId) {
      return database.read((sql) =>
        sql
          .all<{ agent_id: string }>(
            "SELECT m.agent_id FROM room_members m " +
              "JOIN room_member_wakes w ON w.room_id = m.room_id AND w.agent_id = m.agent_id " +
              "WHERE m.room_id = ? AND w.seq > m.read_cursor " +
              "GROUP BY m.agent_id, m.position ORDER BY m.position ASC",
            roomId,
          )
          .map((member) => member.agent_id),
      );
    },

    getWakeMessage(roomId, agentId, afterSeq, throughSeq) {
      return database.read((sql) => {
        const row = sql.get<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS_PREFIXED} FROM room_member_wakes w JOIN room_messages m ` +
            "ON m.room_id = w.room_id AND m.seq = w.seq " +
            "WHERE w.room_id = ? AND w.agent_id = ? AND w.seq > ? AND w.seq <= ? " +
            "ORDER BY w.seq DESC LIMIT 1",
          roomId,
          agentId,
          afterSeq,
          throughSeq,
        );
        return row ? storedMessageToProtocol(rowToMessage(row)) : null;
      });
    },

    getOpenDelivery(roomId, agentId) {
      return database.read((sql) => {
        const row = sql.get<DeliveryRow>(
          `SELECT ${DELIVERY_COLUMNS_PREFIXED} FROM room_deliveries d JOIN room_members m ` +
            "ON m.room_id = d.room_id AND m.agent_id = d.agent_id " +
            "WHERE d.room_id = ? AND d.agent_id = ? AND d.status IN ('pending', 'failed') " +
            "AND d.through_seq > m.read_cursor " +
            "ORDER BY d.updated_at DESC, d.from_seq DESC LIMIT 1",
          roomId,
          agentId,
        );
        return row ? rowToDelivery(row) : null;
      });
    },

    getDelivery(roomId, agentId, deliveryId) {
      return database.read((sql) => {
        const row = sql.get<DeliveryRow>(
          `SELECT ${DELIVERY_COLUMNS} FROM room_deliveries ` +
            "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
          roomId,
          agentId,
          encode(deliveryId),
        );
        return row ? rowToDelivery(row) : null;
      });
    },

    listPendingDeliveries(roomId) {
      return database.read((sql) => readPendingDeliveries(sql, roomId));
    },

    markPendingDeliveriesPaused(roomId, updatedAt) {
      database.write((sql) => {
        sql.run(
          "UPDATE room_deliveries SET status = 'failed', error_json = ?, updated_at = ?, " +
            "next_retry_at = NULL " +
            "WHERE room_id = ? AND status = 'pending'",
          encode("Room paused"),
          updatedAt,
          roomId,
        );
      });
    },

    saveDelivery(input: SaveRoomDeliveryInput) {
      return database.write((sql) => {
        sql.run(
          `INSERT INTO room_deliveries (${DELIVERY_COLUMNS}) ` +
            "VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?, 0, NULL) " +
            "ON CONFLICT (room_id, agent_id, delivery_id_json) DO UPDATE SET " +
            "from_seq = excluded.from_seq, through_seq = excluded.through_seq, status = 'pending', " +
            "provenance_json = excluded.provenance_json, error_json = NULL, " +
            "updated_at = excluded.updated_at, attempt = 0, next_retry_at = NULL",
          input.roomId,
          input.agentId,
          encode(input.deliveryId),
          input.fromSeq,
          input.throughSeq,
          JSON.stringify(input.provenance),
          input.createdAt,
          input.createdAt,
        );
        const row = sql.get<DeliveryRow>(
          `SELECT ${DELIVERY_COLUMNS} FROM room_deliveries ` +
            "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
          input.roomId,
          input.agentId,
          encode(input.deliveryId),
        );
        if (!row) throw new Error(`Room delivery ${input.deliveryId} was not persisted`);
        return rowToDelivery(row);
      });
    },

    markDeliveryDelivered(input: MarkRoomDeliveryDeliveredInput): RoomDeliveryCompletion {
      return database.write((sql) => {
        const delivery = sql.get<DeliveryRow>(
          `SELECT ${DELIVERY_COLUMNS} FROM room_deliveries ` +
            "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
          input.roomId,
          input.agentId,
          encode(input.deliveryId),
        );
        if (!delivery) {
          return {
            delivered: false,
            memberPresent: false,
            roomPaused: false,
            hasMoreWakes: false,
            advancedTo: null,
          };
        }
        sql.run(
          "UPDATE room_deliveries SET status = 'delivered', error_json = NULL, " +
            "updated_at = ?, next_retry_at = NULL " +
            "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
          input.updatedAt,
          input.roomId,
          input.agentId,
          encode(input.deliveryId),
        );
        const room = readRoomRow(sql, input.roomId);
        const member = sql.get<MemberRow>(
          `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? AND agent_id = ?`,
          input.roomId,
          input.agentId,
        );
        if (!room || !member) {
          return {
            delivered: true,
            memberPresent: false,
            roomPaused: room?.paused === "manual",
            hasMoreWakes: false,
            advancedTo: null,
          };
        }
        const nextCursor = Math.max(member.read_cursor, delivery.through_seq);
        if (nextCursor !== member.read_cursor) {
          sql.run(
            "UPDATE room_members SET read_cursor = ? WHERE room_id = ? AND agent_id = ?",
            nextCursor,
            input.roomId,
            input.agentId,
          );
        }
        sql.run(
          "DELETE FROM room_member_wakes WHERE room_id = ? AND agent_id = ? AND seq <= ?",
          input.roomId,
          input.agentId,
          nextCursor,
        );
        const hasMore = sql.get<{ present: number }>(
          "SELECT 1 AS present FROM room_member_wakes " +
            "WHERE room_id = ? AND agent_id = ? AND seq > ? LIMIT 1",
          input.roomId,
          input.agentId,
          nextCursor,
        );
        return {
          delivered: true,
          memberPresent: true,
          roomPaused: room.paused === "manual",
          hasMoreWakes: Boolean(hasMore),
          advancedTo: nextCursor,
        };
      });
    },

    markDeliveryAttempted(input) {
      return database.write((sql) => {
        sql.run(
          "UPDATE room_deliveries SET status = 'pending', error_json = NULL, " +
            "attempt = attempt + 1, next_retry_at = NULL, updated_at = ? " +
            "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
          input.updatedAt,
          input.roomId,
          input.agentId,
          encode(input.deliveryId),
        );
        const row = sql.get<DeliveryRow>(
          `SELECT ${DELIVERY_COLUMNS} FROM room_deliveries ` +
            "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
          input.roomId,
          input.agentId,
          encode(input.deliveryId),
        );
        return row ? rowToDelivery(row) : null;
      });
    },

    markDeliveryFailed(input: MarkRoomDeliveryFailedInput): void {
      database.write((sql) => {
        sql.run(
          "UPDATE room_deliveries SET status = 'failed', error_json = ?, updated_at = ?, " +
            "attempt = COALESCE(?, attempt), next_retry_at = ? " +
            "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
          encode(input.error),
          input.updatedAt,
          input.attempt ?? null,
          input.nextRetryAt ?? null,
          input.roomId,
          input.agentId,
          encode(input.deliveryId),
        );
      });
    },

    listRetryableDeliveries() {
      return database.read((sql) =>
        sql
          .all<DeliveryRow>(
            `SELECT ${DELIVERY_COLUMNS_PREFIXED} FROM room_deliveries d JOIN room_members m ` +
              "ON m.room_id = d.room_id AND m.agent_id = d.agent_id " +
              "WHERE d.status IN ('pending', 'failed') AND m.read_cursor < d.through_seq " +
              "ORDER BY d.created_at ASC, d.room_id ASC, d.agent_id ASC",
          )
          .map(rowToDelivery),
      );
    },

    listDueDeliveries(dueAt) {
      return database.read((sql) =>
        sql
          .all<DeliveryRow>(
            `SELECT ${DELIVERY_COLUMNS_PREFIXED} FROM room_deliveries d ` +
              "JOIN room_members m ON m.room_id = d.room_id AND m.agent_id = d.agent_id " +
              "JOIN rooms r ON r.id = d.room_id " +
              "WHERE d.status = 'failed' AND d.next_retry_at IS NOT NULL AND d.next_retry_at <= ? " +
              "AND m.read_cursor < d.through_seq AND r.paused = 'none' " +
              "ORDER BY d.created_at ASC, d.room_id ASC, d.agent_id ASC",
            dueAt,
          )
          .map(rowToDelivery),
      );
    },

    listOrphanWakes() {
      return database.read((sql) =>
        sql
          .all<{ room_id: string; agent_id: string }>(
            "SELECT DISTINCT w.room_id, w.agent_id FROM room_member_wakes w " +
              "JOIN room_members m ON m.room_id = w.room_id AND m.agent_id = w.agent_id " +
              "JOIN rooms r ON r.id = w.room_id " +
              "WHERE w.seq > m.read_cursor AND r.paused = 'none' AND NOT EXISTS (" +
              "SELECT 1 FROM room_deliveries d WHERE d.room_id = w.room_id " +
              "AND d.agent_id = w.agent_id AND d.status IN ('pending', 'failed') " +
              "AND d.through_seq > m.read_cursor" +
              ") ORDER BY w.room_id ASC, w.agent_id ASC",
          )
          .map((row) => ({ roomId: row.room_id, agentId: row.agent_id })),
      );
    },

    listPendingDispatchJobs(): RoomDispatchJobRecord[] {
      return database.read((sql) =>
        sql
          .all<{
            room_id: string;
            added_agent_ids_json: string;
            target_revision: number;
            created_at: string;
            updated_at: string;
          }>(
            "SELECT room_id, added_agent_ids_json, target_revision, created_at, updated_at " +
              "FROM room_dispatch_jobs ORDER BY updated_at ASC, room_id ASC",
          )
          .map((row) => ({
            roomId: row.room_id,
            addedAgentIds: JSON.parse(row.added_agent_ids_json) as string[],
            targetRevision: row.target_revision,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          })),
      );
    },

    markDispatchJobDelivered(roomId) {
      database.write((sql) => {
        sql.run("DELETE FROM room_dispatch_jobs WHERE room_id = ?", roomId);
      });
    },

    listPendingWithdrawals(): PendingRoomWithdrawal[] {
      return database.read((sql) =>
        sql
          .all<{ room_id: string; agent_id: string; delivery_id_json: string }>(
            "SELECT room_id, agent_id, delivery_id_json FROM room_pending_withdrawals",
          )
          .map((row) => ({
            roomId: row.room_id,
            agentId: row.agent_id,
            deliveryId: decode(row.delivery_id_json),
          })),
      );
    },

    clearPendingWithdrawals(entries) {
      if (entries.length === 0) return;
      database.write((sql) => {
        for (const entry of entries) {
          sql.run(
            "DELETE FROM room_pending_withdrawals " +
              "WHERE room_id = ? AND agent_id = ? AND delivery_id_json = ?",
            entry.roomId,
            entry.agentId,
            encode(entry.deliveryId),
          );
        }
      });
    },

    cleanupExpiredMetadata(input) {
      return database.write((sql) => ({
        deliveredDeliveries: sql.run(
          "DELETE FROM room_deliveries WHERE status = 'delivered' AND updated_at < ?",
          input.deliveredBefore,
        ).changes,
        idempotencyRecords: sql.run(
          "DELETE FROM room_post_idempotency WHERE created_at IS NOT NULL AND created_at < ?",
          input.idempotencyBefore,
        ).changes,
      }));
    },

    markMemberRead(input) {
      return database.write((sql): RoomMemberRecord | null => {
        const member = sql.get<MemberRow>(
          `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? AND agent_id = ?`,
          input.roomId,
          input.agentId,
        );
        if (!member) return null;
        const room = readRoomRow(sql, input.roomId);
        const latestSeq = room ? room.next_seq - 1 : input.seq;
        const nextCursor = Math.max(member.read_cursor, Math.min(input.seq, latestSeq));
        sql.run(
          "UPDATE room_members SET read_cursor = ? WHERE room_id = ? AND agent_id = ?",
          nextCursor,
          input.roomId,
          input.agentId,
        );
        sql.run(
          "DELETE FROM room_member_wakes WHERE room_id = ? AND agent_id = ? AND seq <= ?",
          input.roomId,
          input.agentId,
          nextCursor,
        );
        const updated = sql.get<MemberRow>(
          `SELECT ${MEMBER_COLUMNS} FROM room_members WHERE room_id = ? AND agent_id = ?`,
          input.roomId,
          input.agentId,
        );
        return updated ? rowToMember(updated) : null;
      });
    },

    removeAgentEverywhere(input: RemoveAgentFromRoomsStoreInput): AgentRoomRemovalResult[] {
      return database.write((sql) => {
        const memberships = sql.all<MemberRow>(
          `SELECT ${MEMBER_COLUMNS_PREFIXED} FROM room_members m JOIN rooms r ON r.id = m.room_id ` +
            "WHERE m.agent_id = ? ORDER BY r.updated_at DESC, r.id ASC",
          input.agentId,
        );
        if (memberships.length === 0) return [];

        const removals: AgentRoomRemovalResult[] = [];
        for (const membership of memberships) {
          const roomId = membership.room_id;
          const roomRow = readRoomRow(sql, roomId);
          if (!roomRow) continue;
          const pendingDeliveries = readPendingDeliveries(sql, roomId, input.agentId).map(
            (delivery) => delivery.deliveryId,
          );
          recordPendingWithdrawals(
            sql,
            roomId,
            pendingDeliveries.map((deliveryId) => ({ agentId: input.agentId, deliveryId })),
            input.createdAt,
          );
          const handle = decode(membership.handle_json);
          sql.run(
            "DELETE FROM room_members WHERE room_id = ? AND agent_id = ?",
            roomId,
            input.agentId,
          );
          const seq = roomRow.next_seq;
          const message = insertSystemMessage(sql, {
            id: input.createMessageId(),
            roomId,
            seq,
            text: `@${handle} left the room.`,
            systemEvent: {
              code: "member_left",
              params: { handle, agentId: input.agentId },
            },
            createdAt: input.createdAt,
          });
          sql.run(
            "UPDATE rooms SET next_seq = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
            seq + 1,
            input.createdAt,
            roomId,
          );
          const updatedRoom = readRoomRow(sql, roomId);
          if (!updatedRoom) continue;
          removals.push({
            roomId,
            room: readSummary(sql, updatedRoom),
            members: readMembers(sql, roomId).map(memberToProtocol),
            message: storedMessageToProtocol(message),
            pendingDeliveries,
          });
        }
        return removals;
      });
    },
  };
}
