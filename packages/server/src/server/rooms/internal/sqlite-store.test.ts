import { join } from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { createTempDirSync } from "../../../test-utils/temp-dir.js";
import { openDaemonDatabase, type SchemaModule } from "../../database/index.js";
import { roomsSchema } from "../schema.js";
import {
  createSqliteRoomStore,
  ROOM_LATEST_NON_SYSTEM_MESSAGE_SQL,
  ROOM_LATEST_SYSTEM_MESSAGE_SQL,
} from "./sqlite-store.js";

const logger = pino({ level: "silent" });

describe("SQLite room store query plans and scale", () => {
  test("uses room/seq indexes and lists 100k messages across 200 rooms within a bounded time", () => {
    const database = openDaemonDatabase({
      path: ":memory:",
      modules: [roomsSchema],
      logger,
    });
    try {
      const store = createSqliteRoomStore(database);
      const rooms = Array.from({ length: 200 }, (_, index) =>
        store.createRoom({
          id: `room-${index}`,
          name: `Room ${index}`,
          purpose: null,
          members: [],
          createdAt: "2026-12-22T08:00:00.000Z",
          creationMessageId: `creation-${index}`,
        }),
      );
      const nextSeq = new Map(rooms.map((room) => [room.detail.id, 2]));
      const startedAt = performance.now();
      database.write((sql) => {
        for (let index = 0; index < 100_000; index += 1) {
          const roomId = rooms[index % rooms.length]!.detail.id;
          const seq = nextSeq.get(roomId)!;
          nextSeq.set(roomId, seq + 1);
          sql.run(
            "INSERT INTO room_messages " +
              "(id, room_id, seq, author_kind, author_agent_id, author_handle_json, " +
              "author_title_json, text_json, human_mentioned, system_event_json, created_at) " +
              "VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, 0, NULL, ?)",
            `message-${index}`,
            roomId,
            seq,
            index % 23 === 0 ? "system" : "human",
            JSON.stringify(`message ${index}`),
            "2026-12-22T08:00:01.000Z",
          );
        }
      });
      const insertElapsed = performance.now() - startedAt;

      const nonSystemPlan = database.read((sql) =>
        sql.all<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${ROOM_LATEST_NON_SYSTEM_MESSAGE_SQL}`,
          rooms[0]!.detail.id,
        ),
      );
      const systemPlan = database.read((sql) =>
        sql.all<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${ROOM_LATEST_SYSTEM_MESSAGE_SQL}`,
          rooms[0]!.detail.id,
        ),
      );
      expect(nonSystemPlan.map((row) => row.detail).join("\n")).toContain(
        "idx_room_messages_room_non_system_seq",
      );
      expect(systemPlan.map((row) => row.detail).join("\n")).toContain(
        "idx_room_messages_room_system_seq",
      );

      database.read((sql) => sql.get(ROOM_LATEST_NON_SYSTEM_MESSAGE_SQL, rooms[0]!.detail.id));
      const lookupStarted = performance.now();
      for (let index = 0; index < 20; index += 1) {
        database.read((sql) =>
          sql.get(ROOM_LATEST_NON_SYSTEM_MESSAGE_SQL, rooms[index]!.detail.id),
        );
      }
      const averageLookupMs = (performance.now() - lookupStarted) / 20;
      expect(averageLookupMs).toBeLessThan(20);

      const listStarted = performance.now();
      const page = store.listRoomsPage({ limit: 200 });
      const listElapsed = performance.now() - listStarted;
      expect(page.rooms).toHaveLength(200);
      expect(page.nextCursor).toBeNull();
      expect(page.rooms.every((room) => room.lastMessage !== null)).toBe(true);
      expect(listElapsed).toBeLessThan(2_000);
      expect(insertElapsed).toBeLessThan(10_000);
    } finally {
      database.close();
    }
  });

  test("migrates the v1 rooms schema additively and backfills idempotency timestamps", () => {
    const path = join(createTempDirSync("paseo-rooms-migration-"), "paseo.db");
    const v1Schema: SchemaModule = {
      name: "rooms",
      migrations: [roomsSchema.migrations[0]!],
    };
    let database = openDaemonDatabase({ path, modules: [v1Schema], logger });
    database.write((sql) => {
      sql.run(
        "INSERT INTO rooms (id, name_json, purpose_json, paused, next_seq, human_seen_seq, " +
          "created_at, updated_at) VALUES ('room-old', ?, NULL, 'none', 3, 0, ?, ?)",
        JSON.stringify("Old room"),
        "2026-12-20T08:00:00.000Z",
        "2026-12-20T08:00:01.000Z",
      );
      sql.run(
        "INSERT INTO room_messages (id, room_id, seq, author_kind, author_agent_id, " +
          "author_handle_json, author_title_json, text_json, human_mentioned, created_at) " +
          "VALUES ('m1', 'room-old', 1, 'system', NULL, NULL, NULL, ?, 0, ?)",
        JSON.stringify("Room created."),
        "2026-12-20T08:00:00.000Z",
      );
      sql.run(
        "INSERT INTO room_messages (id, room_id, seq, author_kind, author_agent_id, " +
          "author_handle_json, author_title_json, text_json, human_mentioned, created_at) " +
          "VALUES ('m2', 'room-old', 2, 'human', NULL, NULL, NULL, ?, 0, ?)",
        JSON.stringify("legacy message"),
        "2026-12-20T08:00:01.000Z",
      );
      sql.run(
        "INSERT INTO room_post_idempotency (room_id, client_message_id_json, message_id) " +
          "VALUES ('room-old', ?, 'm2')",
        JSON.stringify("legacy-client-id"),
      );
    });
    database.close();

    database = openDaemonDatabase({ path, modules: [roomsSchema], logger });
    try {
      const store = createSqliteRoomStore(database);
      expect(store.getRoomSummary("room-old")).toMatchObject({
        id: "room-old",
        revision: 1,
        lastMessage: { id: "m2", text: "legacy message" },
      });
      expect(
        database.read((sql) =>
          sql.get<{ created_at: string | null }>(
            "SELECT created_at FROM room_post_idempotency WHERE room_id = 'room-old'",
          ),
        )?.created_at,
      ).toBe("2026-12-20T08:00:01.000Z");
      expect(store.inspectRoom({ roomId: "room-old" }).messages).toHaveLength(2);
    } finally {
      database.close();
    }
  });
});
