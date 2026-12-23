import { join } from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import type { AgentMessageDelivery } from "../agent/agent-messages/index.js";
import { openDaemonDatabase, type DaemonDatabase, type ReadSql } from "../database/index.js";
import { roomsSchema } from "./schema.js";
import { createSqliteRoomStore } from "./internal/sqlite-store.js";
import { RoomService, type RoomServiceOptions } from "./service.js";
import type { RoomStore } from "./store.js";
import type { RoomEvent } from "./types.js";

const logger = pino({ level: "silent" });

type EnqueueInput = Parameters<AgentMessageDelivery["enqueue"]>[0];
type EnqueueReceipt = Awaited<ReturnType<AgentMessageDelivery["enqueue"]>>;

interface FakeAgent {
  id: string;
  title: string;
  internal?: boolean;
  background?: boolean;
  archivedAt?: string | null;
  labels?: Record<string, string>;
}

class FakeRoomDelivery implements Pick<AgentMessageDelivery, "enqueue" | "withdraw"> {
  readonly enqueues: EnqueueInput[] = [];
  readonly attempts: EnqueueInput[] = [];
  readonly withdraws: Array<{ recipientId: string; messageId: string }> = [];
  readonly withdrawAttempts: Array<{ recipientId: string; messageId: string }> = [];
  failuresRemaining = 0;
  withdrawFailuresRemaining = 0;
  dispatchRejection: Error | null = null;
  autoDeliver: ((message: EnqueueInput) => void | Promise<void>) | null = null;
  beforeEnqueue: ((message: EnqueueInput) => void | Promise<void>) | null = null;
  beforeWithdraw: ((recipientId: string, messageId: string) => void | Promise<void>) | null = null;
  private readonly active = new Map<string, { fingerprint?: string; receipt: EnqueueReceipt }>();

  async enqueue(message: EnqueueInput): Promise<EnqueueReceipt> {
    const id = message.messageId ?? "generated-id";
    const active = this.active.get(id);
    if (active) {
      if (active.fingerprint !== message.fingerprint) {
        throw new Error("agent_request_key_conflict");
      }
      return active.receipt;
    }
    this.attempts.push(message);
    if (this.beforeEnqueue) await this.beforeEnqueue(message);
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error("Agent message queue unavailable");
    }
    const receipt: EnqueueReceipt = {
      status: "queued",
      messageId: id,
      activeTurnBehavior: "queue",
      guidance: "queued",
      dispatched: Promise.resolve().then(() => {
        if (this.dispatchRejection) throw this.dispatchRejection;
        return "turn_started" as const;
      }),
    };
    this.active.set(id, { fingerprint: message.fingerprint, receipt });
    this.enqueues.push(message);
    if (this.autoDeliver) {
      await this.autoDeliver(message);
      this.active.delete(id);
    }
    return receipt;
  }

  async withdraw(recipientId: string, messageId: string) {
    this.withdrawAttempts.push({ recipientId, messageId });
    if (this.beforeWithdraw) await this.beforeWithdraw(recipientId, messageId);
    if (this.withdrawFailuresRemaining > 0) {
      this.withdrawFailuresRemaining -= 1;
      throw new Error("Room delivery withdraw unavailable");
    }
    this.withdraws.push({ recipientId, messageId });
    this.active.delete(messageId);
    return { status: "not_found" as const };
  }
}

interface RoomHarness {
  database: DaemonDatabase;
  store: RoomStore;
  delivery: FakeRoomDelivery;
  events: RoomEvent[];
  service: RoomService;
  createService: (overrides?: Partial<RoomServiceOptions>) => RoomService;
  emitAgentEvent: (event: AgentManagerEvent) => void;
  setAgents: (...agents: FakeAgent[]) => void;
  setNow: (value: string) => void;
  setAgentStorageGet: (
    getter:
      | ((agentId: string) => Promise<StoredAgentRecord | null> | StoredAgentRecord | null)
      | null,
  ) => void;
}

function createHarness(
  input: {
    database?: DaemonDatabase;
    agents?: FakeAgent[];
    autoDeliver?: boolean;
    deliveryBatchSize?: number;
    retryBaseDelayMs?: number;
    retryMaxDelayMs?: number;
    retryPollIntervalMs?: number;
    maintenanceIntervalMs?: number;
    createRoomDispatcher?: RoomServiceOptions["createRoomDispatcher"];
    archiveRoomDispatcher?: RoomServiceOptions["archiveRoomDispatcher"];
  } = {},
): RoomHarness {
  const database =
    input.database ??
    openDaemonDatabase({
      path: ":memory:",
      modules: [roomsSchema],
      logger,
    });
  const agents = new Map<string, FakeAgent>();
  let now = "2026-12-22T08:00:00.000Z";
  const setAgents = (...next: FakeAgent[]) => {
    agents.clear();
    for (const agent of next) agents.set(agent.id, agent);
  };
  let agentStorageGet:
    | ((agentId: string) => Promise<StoredAgentRecord | null> | StoredAgentRecord | null)
    | null = null;
  setAgents(...(input.agents ?? []));
  const agentEventListeners = new Set<(event: AgentManagerEvent) => void>();
  const agentManager = {
    getAgent: (id: string) => {
      const agent = agents.get(id);
      if (!agent) return null;
      return {
        id: agent.id,
        config: { title: agent.title },
        internal: agent.internal,
        background: agent.background,
        labels: agent.labels ?? {},
      } as unknown as ManagedAgent;
    },
    subscribe: (listener: (event: AgentManagerEvent) => void) => {
      agentEventListeners.add(listener);
      return () => agentEventListeners.delete(listener);
    },
  } as unknown as Pick<AgentManager, "getAgent" | "subscribe">;
  const agentStorage = {
    get: async (id: string) => {
      if (agentStorageGet) return await agentStorageGet(id);
      const agent = agents.get(id);
      if (!agent) return null;
      return {
        id: agent.id,
        title: agent.title,
        internal: agent.internal,
        background: agent.background,
        archivedAt: agent.archivedAt ?? null,
        labels: agent.labels ?? {},
      } as unknown as StoredAgentRecord;
    },
  } as unknown as Pick<AgentStorage, "get">;
  const delivery = new FakeRoomDelivery();
  const events: RoomEvent[] = [];
  const store = createSqliteRoomStore(database);
  const serviceOptions: RoomServiceOptions = {
    store,
    agentManager,
    agentStorage,
    delivery: () => delivery,
    ...(input.createRoomDispatcher ? { createRoomDispatcher: input.createRoomDispatcher } : {}),
    ...(input.archiveRoomDispatcher ? { archiveRoomDispatcher: input.archiveRoomDispatcher } : {}),
    logger,
    now: () => now,
    ...(input.deliveryBatchSize !== undefined
      ? { deliveryBatchSize: input.deliveryBatchSize }
      : {}),
    ...(input.retryBaseDelayMs !== undefined ? { retryBaseDelayMs: input.retryBaseDelayMs } : {}),
    ...(input.retryMaxDelayMs !== undefined ? { retryMaxDelayMs: input.retryMaxDelayMs } : {}),
    ...(input.retryPollIntervalMs !== undefined
      ? { retryPollIntervalMs: input.retryPollIntervalMs }
      : {}),
    ...(input.maintenanceIntervalMs !== undefined
      ? { maintenanceIntervalMs: input.maintenanceIntervalMs }
      : {}),
  };
  const createService = (overrides: Partial<RoomServiceOptions> = {}) =>
    new RoomService({ ...serviceOptions, ...overrides });
  const service = createService();
  service.subscribe((event) => events.push(event));
  if (input.autoDeliver) {
    delivery.autoDeliver = async (message) => {
      if (message.fingerprint) await service.handleDeliveryDelivered(message.fingerprint);
    };
  }
  return {
    database,
    store,
    delivery,
    events,
    service,
    createService,
    emitAgentEvent: (event) => {
      for (const listener of agentEventListeners) listener(event);
    },
    setAgents,
    setNow: (value) => {
      now = value;
    },
    setAgentStorageGet: (getter) => {
      agentStorageGet = getter;
    },
  };
}

function tempDatabasePath(): string {
  return join(createTempDirSync("paseo-rooms-"), "paseo.db");
}

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function deliveryRow(
  database: DaemonDatabase,
  roomId: string,
  agentId: string,
): { status: string; attempt: number; next_retry_at: string | null; through_seq: number } {
  const row = database.read((sql) =>
    sql.get<{
      status: string;
      attempt: number;
      next_retry_at: string | null;
      through_seq: number;
    }>(
      "SELECT status, attempt, next_retry_at, through_seq FROM room_deliveries " +
        "WHERE room_id = ? AND agent_id = ? ORDER BY updated_at DESC, from_seq DESC LIMIT 1",
      roomId,
      agentId,
    ),
  );
  if (!row) throw new Error("Expected a room delivery row");
  return row;
}

function countReadSql(database: DaemonDatabase): {
  database: DaemonDatabase;
  count: () => number;
  reset: () => void;
} {
  let reads = 0;
  return {
    database: {
      write: (fn) => database.write(fn),
      read: (fn) =>
        database.read((sql) => {
          const counted = new Proxy(sql as ReadSql, {
            get(target, property, receiver) {
              const value = Reflect.get(target, property, receiver) as unknown;
              if (property === "get" || property === "all" || property === "iterate") {
                return (...args: unknown[]) => {
                  reads += 1;
                  return Reflect.apply(value as (...input: unknown[]) => unknown, target, args);
                };
              }
              return value;
            },
          }) as ReadSql;
          return fn(counted);
        }),
      close: () => database.close(),
    },
    count: () => reads,
    reset: () => {
      reads = 0;
    },
  };
}

describe("RoomService persistence and mentions", () => {
  test("creates unique Unicode handles, system messages, pagination, and client idempotency", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "实现工程师" },
        { id: "b", title: "实现工程师" },
        { id: "c", title: "human" },
      ],
    });
    try {
      const created = await harness.service.createRoom({
        name: "团队 room",
        purpose: "Ship together",
        memberAgentIds: ["a", "b", "c"],
      });
      expect(created.members.map((member) => member.handle)).toEqual([
        "实现工程师",
        "实现工程师-2",
        "human-2",
      ]);
      expect(created.messages[0]).toMatchObject({
        seq: 1,
        author: { kind: "system" },
        text: "Room created with @实现工程师, @实现工程师-2, @human-2.",
      });

      await expect(
        harness.service.createRoom({ name: "团队 room", memberAgentIds: [] }),
      ).rejects.toMatchObject({ code: "room_name_conflict" });

      for (let index = 0; index < 10; index += 1) {
        await harness.service.postRoomMessage({
          roomId: created.id,
          text: `message-${index}`,
          poster: { kind: "agent", agentId: "a" },
        });
      }
      const firstPage = harness.service.inspectRoom({ roomId: created.id, limit: 3 });
      expect(firstPage.messages.map((message) => message.text)).toEqual([
        "message-7",
        "message-8",
        "message-9",
      ]);
      expect(firstPage.hasEarlierMessages).toBe(true);

      const earlier = harness.service.inspectRoom({
        roomId: created.id,
        beforeSeq: firstPage.messages[0]!.seq,
        limit: 2,
      });
      expect(earlier.messages.map((message) => message.text)).toEqual(["message-5", "message-6"]);
      expect(earlier.hasEarlierMessages).toBe(true);

      const first = await harness.service.postRoomMessage({
        roomId: created.id,
        text: "idempotent",
        clientMessageId: "client-1",
        poster: { kind: "agent", agentId: "a" },
      });
      const second = await harness.service.postRoomMessage({
        roomId: created.id,
        text: "idempotent retry",
        clientMessageId: "client-1",
        poster: { kind: "agent", agentId: "a" },
      });
      expect(second.message.id).toBe(first.message.id);
      expect(
        harness.service
          .inspectRoom({ roomId: created.id })
          .messages.filter((message) => message.id === first.message.id),
      ).toHaveLength(1);

      const mentioned = await harness.service.postRoomMessage({
        roomId: created.id,
        text: "@human please confirm",
        poster: { kind: "agent", agentId: "b" },
      });
      expect(mentioned.room.unreadMentionCount).toBe(1);
      expect(harness.events.some((event) => event.type === "room.mention")).toBe(true);
      expect((await harness.service.markSeen({ roomId: created.id })).unreadMentionCount).toBe(0);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("applies human and agent wake rules, preserves provenance, and resumes missed messages", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
        { id: "c", title: "Gamma" },
      ],
      autoDeliver: true,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Wake rules",
        memberAgentIds: ["a", "b", "c"],
      });
      harness.delivery.enqueues.length = 0;

      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "human broadcast",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues.map((item) => item.recipientId).sort()).toEqual([
        "a",
        "b",
        "c",
      ]);
      expect(harness.delivery.enqueues.every((item) => item.source === undefined)).toBe(true);
      expect(harness.delivery.enqueues[0]!.text).toContain("room_post");
      expect(harness.delivery.enqueues[0]!.text).toContain("human broadcast");

      harness.delivery.enqueues.length = 0;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "no mention",
        poster: { kind: "agent", agentId: "a" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);

      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@beta check this",
        poster: { kind: "agent", agentId: "a" },
      });
      expect(harness.delivery.enqueues).toHaveLength(1);
      expect(harness.delivery.enqueues[0]).toMatchObject({
        recipientId: "b",
        source: { kind: "agent-message", agentId: "a", title: "Alpha" },
        activeTurnBehavior: "queue",
      });

      harness.delivery.enqueues.length = 0;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@unknown only",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);

      harness.delivery.enqueues.length = 0;
      const mention = await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@human need input",
        poster: { kind: "agent", agentId: "a" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);
      expect(mention.room.unreadMentionCount).toBe(1);

      await harness.service.setPaused({ roomId: room.id, paused: true });
      harness.delivery.enqueues.length = 0;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "missed while paused",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);
      const paused = harness.service.inspectRoom({ roomId: room.id });
      expect(paused.paused).toBe("manual");
      expect(paused.messages.at(-1)?.text).toBe("missed while paused");

      const resumed = await harness.service.setPaused({ roomId: room.id, paused: false });
      expect(resumed.paused).toBe("none");
      expect(resumed.lastMessage?.text).toBe("missed while paused");
      expect(harness.delivery.enqueues.map((item) => item.recipientId).sort()).toEqual([
        "a",
        "b",
        "c",
      ]);
      expect(
        harness.delivery.enqueues.every((item) => item.text.includes("missed while paused")),
      ).toBe(true);
      expect(harness.service.inspectRoom({ roomId: room.id }).messages.at(-1)).toMatchObject({
        author: { kind: "system" },
        text: "Room resumed.",
      });
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("preserves unread data on delivery failure, deduplicates retries, and recovers after restart", async () => {
    const databasePath = tempDatabasePath();
    const agents: FakeAgent[] = [{ id: "a", title: "Alpha" }];
    let database = openDaemonDatabase({ path: databasePath, modules: [roomsSchema], logger });
    let harness = createHarness({ database, agents });
    const room = await harness.service.createRoom({
      name: "Durable delivery",
      memberAgentIds: ["a"],
    });
    harness.delivery.failuresRemaining = 1;
    await harness.service.postRoomMessage({
      roomId: room.id,
      text: "retry me",
      poster: { kind: "human" },
    });
    expect(harness.delivery.attempts).toHaveLength(1);
    expect(harness.service.inspectRoom({ roomId: room.id }).messages.at(-1)?.text).toBe("retry me");
    expect(
      database.read((sql) =>
        sql.get<{ status: string }>(
          "SELECT status FROM room_deliveries WHERE room_id = ? AND agent_id = 'a'",
          room.id,
        ),
      )?.status,
    ).toBe("failed");

    await harness.service.start();
    await harness.service.start();
    expect(harness.delivery.enqueues).toHaveLength(1);
    expect(harness.delivery.enqueues[0]).toMatchObject({
      recipientId: "a",
      activeTurnBehavior: "queue",
    });
    const deliveryId = harness.delivery.enqueues[0]!.messageId!;
    expect(harness.delivery.enqueues[0]!.text).toContain("retry me");

    await harness.service.close();
    database.close();

    database = openDaemonDatabase({ path: databasePath, modules: [roomsSchema], logger });
    harness = createHarness({ database, agents });
    const recovered = harness.service.inspectRoom({ roomId: room.id });
    expect(recovered.name).toBe("Durable delivery");
    expect(recovered.members).toHaveLength(1);
    expect(recovered.messages.at(-1)?.text).toBe("retry me");

    await harness.service.start();
    expect(harness.delivery.enqueues).toHaveLength(1);
    expect(harness.delivery.enqueues[0]!.messageId).toBe(deliveryId);

    await harness.service.close();
    database.close();
  });

  test("pausing withdraws already-queued deliveries and resume schedules them again", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Pause pending",
        memberAgentIds: ["a", "b"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "queued before pause",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(2);
      const queuedIds = harness.delivery.enqueues.map((item) => item.messageId);

      await harness.service.setPaused({ roomId: room.id, paused: true });
      expect(harness.delivery.withdraws).toHaveLength(2);

      await harness.service.setPaused({ roomId: room.id, paused: false });
      expect(harness.delivery.enqueues).toHaveLength(4);
      expect(
        harness.delivery.enqueues
          .slice(2)
          .map((item) => item.messageId)
          .sort(),
      ).toEqual([...queuedIds].sort());
      expect(
        harness.delivery.enqueues
          .slice(2)
          .every((item) => item.text.includes("queued before pause")),
      ).toBe(true);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("removes archived or deleted agents from rooms and drops their pending deliveries", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Lifecycle",
        memberAgentIds: ["a", "b"],
      });
      harness.delivery.enqueues.length = 0;
      harness.events.length = 0;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "pending",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(2);
      const aDelivery = harness.delivery.enqueues.find((item) => item.recipientId === "a")!;

      await harness.service.removeAgent("a");
      const after = harness.service.inspectRoom({ roomId: room.id });
      expect(after.members.map((member) => member.agentId)).toEqual(["b"]);
      expect(after.messages.at(-1)).toMatchObject({
        author: { kind: "system" },
        text: "@alpha left the room.",
      });
      expect(harness.delivery.withdraws).toContainEqual({
        recipientId: "a",
        messageId: aDelivery.messageId!,
      });
      expect(
        harness.database.read((sql) =>
          sql.get<{ count: number }>(
            "SELECT COUNT(*) AS count FROM room_members WHERE room_id = ? AND agent_id = 'a'",
            room.id,
          ),
        )?.count,
      ).toBe(0);
      expect(harness.events.filter((event) => event.type === "room.members_updated")).toHaveLength(
        1,
      );
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });
});

describe("RoomService no-cap behavior", () => {
  test("accepts old plugin thresholds without rejection, auto-pause, or message pruning", async () => {
    const agentCount = 31;
    const agents: FakeAgent[] = Array.from({ length: agentCount }, (_, index) => ({
      id: `agent-${index}`,
      title: `Agent ${index}`,
    }));
    const harness = createHarness({ agents, autoDeliver: true });
    try {
      const createdRooms = [];
      for (let index = 0; index < 51; index += 1) {
        createdRooms.push(
          await harness.service.createRoom({
            name: `room-${index}`,
            ...(index < 11 ? { memberAgentIds: ["agent-0"] } : {}),
          }),
        );
      }
      expect(harness.service.listRooms()).toHaveLength(51);

      const bigRoom = await harness.service.createRoom({
        name: "thirty-one-members",
        memberAgentIds: agents.map((agent) => agent.id),
      });
      expect(bigRoom.members).toHaveLength(31);

      const longText = `LONG-${"字".repeat(12_000)}`;
      for (let index = 0; index < 501; index += 1) {
        await harness.service.postRoomMessage({
          roomId: bigRoom.id,
          text: index === 500 ? longText : `stored-${index}`,
          poster: { kind: "agent", agentId: "agent-0" },
        });
      }
      const inspected = harness.service.inspectRoom({ roomId: bigRoom.id });
      expect(inspected.paused).toBe("none");
      expect(inspected.messages).toHaveLength(502);
      expect(inspected.messages.filter((message) => message.author.kind !== "system")).toHaveLength(
        501,
      );
      expect(inspected.messages.at(-1)?.text).toBe(longText);
      expect(inspected.messages.at(-1)?.text).toHaveLength(12_005);

      const wakeRoom = await harness.service.createRoom({
        name: "thirty-one-wakeups",
        memberAgentIds: ["agent-0", "agent-1"],
      });
      harness.delivery.enqueues.length = 0;
      for (let index = 0; index < 31; index += 1) {
        await harness.service.postRoomMessage({
          roomId: wakeRoom.id,
          text: index % 2 === 0 ? "@agent-1 wake" : "@agent-0 wake",
          poster: { kind: "agent", agentId: index % 2 === 0 ? "agent-0" : "agent-1" },
        });
      }
      expect(harness.delivery.enqueues).toHaveLength(31);
      expect(harness.service.inspectRoom({ roomId: wakeRoom.id }).paused).toBe("none");
      expect(harness.service.listRooms().length).toBeGreaterThanOrEqual(53);
      expect(harness.events.some((event) => event.type === "room.deleted")).toBe(false);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });
});

describe("RoomService remediation behavior", () => {
  test("never wakes an agent author, filters own history, and advances through own-only batches", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
      autoDeliver: true,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Author exclusion",
        memberAgentIds: ["a", "b"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "b own earlier message",
        poster: { kind: "agent", agentId: "b" },
      });
      harness.delivery.enqueues.length = 0;

      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@all ping from alpha",
        poster: { kind: "agent", agentId: "a" },
      });
      expect(harness.delivery.enqueues.map((item) => item.recipientId)).toEqual(["b"]);
      expect(harness.delivery.enqueues[0]!.text).toContain("@all ping from alpha");
      expect(harness.delivery.enqueues[0]!.text).not.toContain("b own earlier message");
      expect(harness.delivery.enqueues[0]!.unarchive).toBe(false);

      harness.delivery.enqueues.length = 0;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@alpha self mention",
        poster: { kind: "agent", agentId: "a" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);

      const ownSeq = harness.service
        .inspectRoom({ roomId: room.id })
        .messages.find((message) => message.text === "@alpha self mention")!.seq;
      harness.database.write((sql) => {
        sql.run(
          "UPDATE room_members SET read_cursor = 2 WHERE room_id = ? AND agent_id = 'a'",
          room.id,
        );
        sql.run(
          "INSERT INTO room_member_wakes (room_id, agent_id, seq) VALUES (?, 'a', ?)",
          room.id,
          ownSeq,
        );
      });
      await harness.service.setPaused({ roomId: room.id, paused: true });
      harness.delivery.enqueues.length = 0;
      await harness.service.setPaused({ roomId: room.id, paused: false });
      expect(harness.delivery.enqueues).toHaveLength(0);
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(ownSeq);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("treats human @human as a no-op while preserving plain broadcast and agent-to-human mentions", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
      autoDeliver: true,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Human mention semantics",
        memberAgentIds: ["a", "b"],
      });
      harness.delivery.enqueues.length = 0;
      harness.events.length = 0;

      const humanOnly = await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@human",
        poster: { kind: "human" },
      });
      expect(humanOnly.room.unreadMentionCount).toBe(0);
      expect(harness.delivery.enqueues).toHaveLength(0);
      expect(harness.events.some((event) => event.type === "room.mention")).toBe(false);

      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "plain human broadcast",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues.map((item) => item.recipientId).sort()).toEqual(["a", "b"]);

      harness.delivery.enqueues.length = 0;
      const agentMention = await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@human please review",
        poster: { kind: "agent", agentId: "a" },
      });
      expect(agentMention.room.unreadMentionCount).toBe(1);
      expect(harness.delivery.enqueues).toHaveLength(0);
      expect(harness.events.some((event) => event.type === "room.mention")).toBe(true);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("resume delivers only members with stored wakes and never wakes the author", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Resume wakes",
        memberAgentIds: ["a", "b"],
      });
      await harness.service.setPaused({ roomId: room.id, paused: true });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "agent message without mentions",
        poster: { kind: "agent", agentId: "a" },
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "@all wake only beta",
        poster: { kind: "agent", agentId: "a" },
      });
      harness.delivery.enqueues.length = 0;
      await harness.service.setPaused({ roomId: room.id, paused: false });
      expect(harness.delivery.enqueues.map((item) => item.recipientId)).toEqual(["b"]);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("enforces a single member eligibility rule for create/add and existing ineligible members", async () => {
    const harness = createHarness({
      agents: [
        { id: "normal", title: "Normal" },
        { id: "background", title: "Background", background: true },
        { id: "internal", title: "Internal", internal: true },
        { id: "archived", title: "Archived", archivedAt: "2026-12-01T00:00:00.000Z" },
        {
          id: "delegated",
          title: "Delegated",
          labels: { [PARENT_AGENT_ID_LABEL]: "normal" },
        },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Eligibility",
        memberAgentIds: ["normal"],
      });
      for (const [agentId, code] of [
        ["background", "agent_background"],
        ["internal", "agent_internal"],
        ["archived", "agent_archived"],
        ["delegated", "agent_delegated"],
      ] as const) {
        await expect(
          harness.service.createRoom({ name: `bad-${agentId}`, memberAgentIds: [agentId] }),
        ).rejects.toMatchObject({ code });
        await expect(harness.service.addMember({ roomId: room.id, agentId })).rejects.toMatchObject(
          { code },
        );
      }

      harness.setAgents({ id: "normal", title: "Normal", background: true });
      harness.delivery.enqueues.length = 0;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "cannot deliver to background",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);
      expect(harness.store.getMember(room.id, "normal")).not.toBeNull();
      expect(deliveryRow(harness.database, room.id, "normal")).toMatchObject({
        status: "failed",
        next_retry_at: null,
      });
      await expect(
        harness.service.removeMember({ roomId: room.id, agentId: "normal" }),
      ).resolves.toMatchObject({
        members: [],
      });
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("keeps UI inspect and history reads separate from contiguous agent unread reads", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Read cursors",
        memberAgentIds: ["a", "b"],
      });
      for (let index = 1; index <= 8; index += 1) {
        await harness.service.postRoomMessage({
          roomId: room.id,
          text: `m${index}`,
          poster: { kind: "human" },
        });
      }

      const unread1 = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
        limit: 2,
      });
      expect(unread1.messages.map((message) => message.text)).toEqual(["m1", "m2"]);
      expect(unread1).toMatchObject({
        readMode: "unread",
        readCursor: 3,
        hasMoreUnread: true,
      });
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(3);

      const uiPage = harness.service.inspectRoom({
        roomId: room.id,
        beforeSeq: 5,
        limit: 2,
      });
      expect(uiPage.messages.map((message) => message.text)).toEqual(["m2", "m3"]);
      expect(uiPage.earlierCount).toBe(2);
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(3);

      const history1 = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
        beforeSeq: 5,
        limit: 2,
      });
      const history2 = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
        beforeSeq: 5,
        limit: 2,
      });
      expect(history1.messages.map((message) => message.text)).toEqual(["m2", "m3"]);
      expect(history2.messages.map((message) => message.text)).toEqual(["m2", "m3"]);
      expect(history1).toMatchObject({ readMode: "history", readCursor: 3 });
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(3);

      const unread2 = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
        limit: 3,
      });
      expect(unread2.messages.map((message) => message.text)).toEqual(["m3", "m4", "m5"]);
      expect(unread2.readCursor).toBe(6);

      const unread3 = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
        limit: 10,
      });
      expect(unread3.messages.map((message) => message.text)).toEqual(["m6", "m7", "m8"]);
      expect(unread3).toMatchObject({ readCursor: 9, hasMoreUnread: false });

      const unread4 = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
      });
      expect(unread4.messages).toEqual([]);
      expect(unread4.readCursor).toBe(9);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("uses the configured technical page size when agent room_read omits limit", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      deliveryBatchSize: 2,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Default read page",
        memberAgentIds: ["a"],
      });
      for (let index = 1; index <= 5; index += 1) {
        await harness.service.postRoomMessage({
          roomId: room.id,
          text: `m${index}`,
          poster: { kind: "human" },
        });
      }

      const first = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
      });
      expect(first.messages.map((message) => message.text)).toEqual(["m1", "m2"]);
      expect(first).toMatchObject({
        readMode: "unread",
        readCursor: 3,
        hasMoreUnread: true,
      });

      const second = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
      });
      expect(second.messages.map((message) => message.text)).toEqual(["m3", "m4"]);
      expect(second).toMatchObject({ readCursor: 5, hasMoreUnread: true });

      const third = await harness.service.readRoomAsAgent({
        roomId: room.id,
        agentId: "a",
      });
      expect(third.messages.map((message) => message.text)).toEqual(["m5"]);
      expect(third).toMatchObject({ readCursor: 6, hasMoreUnread: false });
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("persists English system text with optional systemEvent codes", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "System events",
        memberAgentIds: ["a"],
      });
      expect(room.messages[0]).toMatchObject({
        text: "Room created with @alpha.",
        systemEvent: { code: "room_created", params: { handles: "@alpha" } },
      });
      await harness.service.addMember({ roomId: room.id, agentId: "b" });
      await harness.service.removeMember({ roomId: room.id, agentId: "b" });
      await harness.service.setPaused({ roomId: room.id, paused: true });
      await harness.service.setPaused({ roomId: room.id, paused: false });
      const messages = harness.service.inspectRoom({ roomId: room.id }).messages;
      expect(messages.map((message) => message.systemEvent?.code)).toEqual([
        "room_created",
        "member_joined",
        "member_left",
        "room_paused",
        "room_resumed",
      ]);
      expect(messages.find((message) => message.systemEvent?.code === "member_left")).toMatchObject(
        {
          text: "@beta left the room.",
          systemEvent: { params: { handle: "beta", agentId: "b" } },
        },
      );
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });
});

describe("RoomService delivery lanes, retries, and pagination", () => {
  test("serializes pause with in-flight delivery and adds no queue items after pause returns", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Pause race",
        memberAgentIds: ["a"],
      });
      const entered = createDeferred<void>();
      const release = createDeferred<void>();
      harness.delivery.beforeEnqueue = async () => {
        entered.resolve();
        await release.promise;
      };
      const post = harness.service.postRoomMessage({
        roomId: room.id,
        text: "delivery in flight",
        poster: { kind: "human" },
      });
      await entered.promise;
      const pause = harness.service.setPaused({ roomId: room.id, paused: true });
      release.resolve();
      await Promise.all([post, pause]);

      expect(harness.delivery.enqueues).toHaveLength(1);
      expect(harness.delivery.withdraws).toContainEqual({
        recipientId: "a",
        messageId: harness.delivery.enqueues[0]!.messageId,
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "must not enqueue after pause",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(1);
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "failed",
      });
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("logs failed withdrawals and retries them with backoff", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      retryBaseDelayMs: 1_000,
      retryMaxDelayMs: 2_000,
      retryPollIntervalMs: 0,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Withdraw retry",
        memberAgentIds: ["a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "queued",
        poster: { kind: "human" },
      });
      harness.delivery.withdrawFailuresRemaining = 1;
      await harness.service.setPaused({ roomId: room.id, paused: true });
      expect(harness.delivery.withdrawAttempts).toHaveLength(1);
      expect(harness.delivery.withdraws).toHaveLength(0);

      harness.setNow("2026-12-22T08:00:02.000Z");
      await harness.service.retryDueWork();
      expect(harness.delivery.withdrawAttempts).toHaveLength(2);
      expect(harness.delivery.withdraws).toHaveLength(1);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("withdraws queued deliveries for a paused room when the service restarts", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      retryPollIntervalMs: 0,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Paused restart",
        memberAgentIds: ["a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "queued before pause",
        poster: { kind: "human" },
      });
      harness.delivery.withdrawFailuresRemaining = 1;
      await harness.service.setPaused({ roomId: room.id, paused: true });
      expect(harness.delivery.withdrawAttempts).toHaveLength(1);
      expect(harness.delivery.withdraws).toHaveLength(0);
      await harness.service.close();

      const restarted = harness.createService({ retryPollIntervalMs: 0 });
      try {
        await restarted.start();
        expect(harness.delivery.withdrawAttempts).toHaveLength(2);
        expect(harness.delivery.withdraws).toHaveLength(1);
      } finally {
        await restarted.close();
      }
    } finally {
      harness.database.close();
    }
  });

  test("replays a persisted wake that has no delivery row after a restart", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      retryPollIntervalMs: 0,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Orphan wake",
        memberAgentIds: ["a"],
      });
      harness.store.postRoomMessage({
        roomId: room.id,
        messageId: "msg_orphan_wake",
        text: "recover this wake",
        author: { kind: "human" },
        humanMentioned: false,
        targetAgentIds: ["a"],
        createdAt: "2026-12-22T08:00:01.000Z",
      });
      expect(harness.delivery.enqueues).toHaveLength(0);
      await harness.service.close();

      const restarted = harness.createService({ retryPollIntervalMs: 0 });
      try {
        await restarted.start();
        expect(harness.delivery.enqueues).toHaveLength(1);
        expect(harness.delivery.enqueues[0]).toMatchObject({ recipientId: "a" });
        expect(harness.delivery.enqueues[0]!.text).toContain("recover this wake");
      } finally {
        await restarted.close();
      }
    } finally {
      harness.database.close();
    }
  });

  test("rechecks room state and revision after resolveAgent and before enqueue", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "External state change",
        memberAgentIds: ["a"],
      });
      const entered = createDeferred<void>();
      const release = createDeferred<void>();
      harness.setAgentStorageGet(async (agentId) => {
        if (agentId !== "a") return null;
        entered.resolve();
        await release.promise;
        return {
          id: "a",
          title: "Alpha",
          labels: {},
        } as unknown as StoredAgentRecord;
      });
      const post = harness.service.postRoomMessage({
        roomId: room.id,
        text: "stale delivery",
        poster: { kind: "human" },
      });
      await entered.promise;
      harness.store.setPaused({
        roomId: room.id,
        paused: true,
        messageId: "direct-pause",
        createdAt: "2026-12-22T08:00:01.000Z",
      });
      release.resolve();
      await post;

      expect(harness.delivery.enqueues).toHaveLength(0);
      const row = harness.database.read((sql) =>
        sql.get<{ status: string; error_json: string | null }>(
          "SELECT status, error_json FROM room_deliveries WHERE room_id = ? AND agent_id = 'a'",
          room.id,
        ),
      );
      expect(row?.status).toBe("failed");
      expect(row?.error_json).toContain("Room state changed before delivery");
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("does not mark archived no-op dispatches delivered and keeps their cursor boundary", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Archived no-op",
        memberAgentIds: ["a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "do not restore archived agent",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues[0]!.unarchive).toBe(false);
      const fingerprint = harness.delivery.enqueues[0]!.fingerprint!;
      harness.setAgents({
        id: "a",
        title: "Alpha",
        archivedAt: "2026-12-22T08:00:01.000Z",
      });
      await harness.service.handleDeliveryDelivered(fingerprint);

      expect(harness.store.getMember(room.id, "a")).not.toBeNull();
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(1);
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "failed",
        next_retry_at: null,
      });
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("does not advance the cursor when provider dispatch rejects", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Dispatch rejection",
        memberAgentIds: ["a"],
      });
      harness.delivery.dispatchRejection = new Error("provider rejected room prompt");
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "rejected delivery",
        poster: { kind: "human" },
      });
      await expect
        .poll(() => deliveryRow(harness.database, room.id, "a").status, { timeout: 10_000 })
        .toBe("failed");
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(1);
      expect(deliveryRow(harness.database, room.id, "a").attempt).toBe(1);
      expect(deliveryRow(harness.database, room.id, "a").next_retry_at).not.toBeNull();
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("retains members on transient storage failures and retries delivery", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Transient resolution",
        memberAgentIds: ["a"],
      });
      let failures = 1;
      harness.setAgentStorageGet((agentId) => {
        if (agentId !== "a") return null;
        if (failures > 0) {
          failures -= 1;
          throw new Error("transient storage I/O");
        }
        return {
          id: "a",
          title: "Alpha",
          labels: {},
        } as unknown as StoredAgentRecord;
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "retry after transient",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);
      expect(harness.store.getMember(room.id, "a")).not.toBeNull();
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "failed",
        attempt: 1,
      });
      expect(deliveryRow(harness.database, room.id, "a").next_retry_at).not.toBeNull();

      harness.setNow("2026-12-22T08:00:06.000Z");
      await harness.service.retryDueWork();
      expect(harness.delivery.enqueues).toHaveLength(1);
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "pending",
        attempt: 2,
      });
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("removes a deleted agent from rooms once without duplicating the system message", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Deleted agent",
        memberAgentIds: ["a"],
      });
      harness.setAgents();
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "deleted agent",
        poster: { kind: "human" },
      });
      await harness.service.removeAgent("a");
      const after = harness.service.inspectRoom({ roomId: room.id });
      expect(after.members).toEqual([]);
      expect(
        after.messages.filter(
          (message) =>
            message.author.kind === "system" &&
            message.systemEvent?.code === "member_left" &&
            message.text === "@alpha left the room.",
        ),
      ).toHaveLength(1);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("increments revision on every state change and keeps blocked mutation events ordered", async () => {
    const harness = createHarness({
      agents: [
        { id: "a", title: "Alpha" },
        { id: "b", title: "Beta" },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Revisions",
        memberAgentIds: ["a"],
      });
      expect(room.revision).toBe(1);
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "message",
        poster: { kind: "human" },
      });
      expect(harness.store.getRoomSummary(room.id)?.revision).toBe(2);
      await harness.service.markSeen({ roomId: room.id });
      expect(harness.store.getRoomSummary(room.id)?.revision).toBe(3);
      await harness.service.addMember({ roomId: room.id, agentId: "b" });
      expect(harness.store.getRoomSummary(room.id)?.revision).toBe(4);
      await harness.service.removeMember({ roomId: room.id, agentId: "b" });
      expect(harness.store.getRoomSummary(room.id)?.revision).toBe(5);
      await harness.service.setPaused({ roomId: room.id, paused: true });
      expect(harness.store.getRoomSummary(room.id)?.revision).toBe(6);
      await harness.service.setPaused({ roomId: room.id, paused: false });
      expect(harness.store.getRoomSummary(room.id)?.revision).toBe(7);

      const revisions = harness.events.flatMap((event) =>
        event.type === "room.deleted" || event.payload.room.revision === undefined
          ? []
          : [event.payload.room.revision],
      );
      expect(revisions.length).toBeGreaterThan(0);
      for (let index = 1; index < revisions.length; index += 1) {
        expect(revisions[index]).toBeGreaterThanOrEqual(revisions[index - 1]!);
      }
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("emits a delayed pause summary before any later message summary", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Delayed pause",
        memberAgentIds: ["a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "queued before pause",
        poster: { kind: "human" },
      });
      const entered = createDeferred<void>();
      const release = createDeferred<void>();
      harness.delivery.beforeWithdraw = async () => {
        entered.resolve();
        await release.promise;
      };
      const pause = harness.service.setPaused({ roomId: room.id, paused: true });
      await entered.promise;
      const eventStart = harness.events.length;
      const post = harness.service.postRoomMessage({
        roomId: room.id,
        text: "after pause committed",
        poster: { kind: "human" },
      });
      release.resolve();
      await Promise.all([pause, post]);

      const committedEvents = harness.events.slice(eventStart);
      expect(committedEvents.map((event) => event.type)).toEqual([
        "room.updated",
        "room.message",
        "room.message",
      ]);
      expect(
        committedEvents.map((event) =>
          event.type === "room.deleted" ? null : event.payload.room.revision,
        ),
      ).toEqual([3, 3, 4]);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("delivers long unread room work in technical batches and advances only the batch boundary", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      deliveryBatchSize: 3,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Batched unread",
        memberAgentIds: ["a"],
      });
      await harness.service.setPaused({ roomId: room.id, paused: true });
      for (let index = 1; index <= 8; index += 1) {
        await harness.service.postRoomMessage({
          roomId: room.id,
          text: `batch-${index}`,
          poster: { kind: "human" },
        });
      }
      await harness.service.setPaused({ roomId: room.id, paused: false });
      expect(harness.delivery.enqueues).toHaveLength(1);
      const firstPrompt = harness.delivery.enqueues[0]!.text;
      expect(firstPrompt).toContain("batch-1");
      expect(firstPrompt).toContain("batch-2");
      expect(firstPrompt).toContain("batch-3");
      expect(firstPrompt).not.toContain("batch-4");
      expect(firstPrompt).toContain("More unread remain");
      expect(deliveryRow(harness.database, room.id, "a").through_seq).toBe(5);
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(1);

      await harness.service.handleDeliveryDelivered(harness.delivery.enqueues[0]!.fingerprint!);
      expect(harness.store.getMember(room.id, "a")?.readCursor).toBe(5);
      await expect.poll(() => harness.delivery.enqueues.length, { timeout: 10_000 }).toBe(2);
      expect(harness.delivery.enqueues[1]!.text).toContain("batch-4");
      expect(harness.delivery.enqueues[1]!.text).toContain("batch-6");
      expect(harness.delivery.enqueues[1]!.text).not.toContain("batch-7");
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("persists attempt and next_retry_at with capped exponential backoff across retries", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      retryBaseDelayMs: 100,
      retryMaxDelayMs: 150,
      retryPollIntervalMs: 0,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Backoff",
        memberAgentIds: ["a"],
      });
      harness.delivery.failuresRemaining = 2;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "retry with cap",
        poster: { kind: "human" },
      });
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "failed",
        attempt: 1,
        next_retry_at: "2026-12-22T08:00:00.100Z",
      });

      harness.setNow("2026-12-22T08:00:00.050Z");
      await harness.service.retryDueWork();
      expect(deliveryRow(harness.database, room.id, "a").attempt).toBe(1);

      harness.setNow("2026-12-22T08:00:00.101Z");
      await harness.service.retryDueWork();
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "failed",
        attempt: 2,
        next_retry_at: "2026-12-22T08:00:00.251Z",
      });

      harness.setNow("2026-12-22T08:00:00.300Z");
      await harness.service.retryDueWork();
      expect(harness.delivery.enqueues).toHaveLength(1);
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "pending",
        attempt: 3,
      });
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("does not re-enqueue a pending delivery during the periodic sweep", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      retryPollIntervalMs: 0,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Pending no churn",
        memberAgentIds: ["a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "already queued",
        poster: { kind: "human" },
      });
      const attemptsBefore = harness.delivery.attempts.length;
      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "pending",
        attempt: 1,
      });

      await harness.service.retryDueWork();

      expect(deliveryRow(harness.database, room.id, "a")).toMatchObject({
        status: "pending",
        attempt: 1,
      });
      expect(harness.delivery.attempts).toHaveLength(attemptsBefore);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("periodic retry sweep recovers a due failed delivery while the daemon is running", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      retryBaseDelayMs: 1,
      retryMaxDelayMs: 4,
      retryPollIntervalMs: 5,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Periodic retry",
        memberAgentIds: ["a"],
      });
      await harness.service.start();
      harness.delivery.failuresRemaining = 1;
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "retry periodically",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(0);
      harness.setNow("2026-12-22T08:00:00.010Z");
      await expect.poll(() => harness.delivery.enqueues.length, { timeout: 1_000 }).toBe(1);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("cleans delivered and idempotency metadata without deleting room messages", async () => {
    const harness = createHarness({
      agents: [{ id: "a", title: "Alpha" }],
      autoDeliver: true,
    });
    try {
      const room = await harness.service.createRoom({
        name: "Cleanup",
        memberAgentIds: ["a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "old client message",
        clientMessageId: "old",
        poster: { kind: "human" },
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "new client message",
        clientMessageId: "new",
        poster: { kind: "human" },
      });
      expect(harness.delivery.enqueues).toHaveLength(2);
      const messageCount = harness.service.inspectRoom({ roomId: room.id }).messages.length;
      harness.database.write((sql) => {
        sql.run(
          "UPDATE room_deliveries SET updated_at = ? " +
            "WHERE rowid = (SELECT MIN(rowid) FROM room_deliveries WHERE room_id = ?)",
          "2026-12-01T00:00:00.000Z",
          room.id,
        );
        sql.run(
          "UPDATE room_post_idempotency SET created_at = ? WHERE room_id = ? " +
            "AND client_message_id_json = ?",
          "2026-12-01T00:00:00.000Z",
          room.id,
          JSON.stringify("old"),
        );
      });

      expect(harness.service.cleanupExpiredMetadata("2026-12-23T08:00:00.000Z")).toEqual({
        deliveredDeliveries: 1,
        idempotencyRecords: 1,
      });
      expect(
        harness.database.read((sql) =>
          sql.get<{ count: number }>(
            "SELECT COUNT(*) AS count FROM room_deliveries WHERE room_id = ?",
            room.id,
          ),
        )?.count,
      ).toBe(1);
      expect(
        harness.database.read((sql) =>
          sql.get<{ count: number }>(
            "SELECT COUNT(*) AS count FROM room_post_idempotency WHERE room_id = ?",
            room.id,
          ),
        )?.count,
      ).toBe(1);
      expect(harness.service.inspectRoom({ roomId: room.id }).messages).toHaveLength(messageCount);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("paginates room lists with stable cursors and a constant number of batch SQL statements", async () => {
    const realDatabase = openDaemonDatabase({
      path: ":memory:",
      modules: [roomsSchema],
      logger,
    });
    const counted = countReadSql(realDatabase);
    const harness = createHarness({ database: counted.database, agents: [] });
    try {
      for (let index = 1; index <= 6; index += 1) {
        harness.setNow(`2026-12-22T08:00:0${index}.000Z`);
        await harness.service.createRoom({ name: `room-${index}` });
      }

      const seen: string[] = [];
      const counts: number[] = [];
      let cursor: string | null = null;
      do {
        counted.reset();
        const page = harness.service.listRoomsPage({
          limit: 2,
          ...(cursor ? { cursor } : {}),
        });
        counts.push(counted.count());
        seen.push(...page.rooms.map((room) => room.name));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(["room-6", "room-5", "room-4", "room-3", "room-2", "room-1"]);
      expect(new Set(seen).size).toBe(6);
      expect(new Set(counts).size).toBe(1);

      counted.reset();
      harness.service.listRoomsPage({ limit: 6 });
      expect(counted.count()).toBe(counts[0]);

      harness.setNow("2026-12-22T08:01:00.000Z");
      for (let index = 0; index < 400; index += 1) {
        await harness.service.createRoom({ name: `bulk-${index}` });
      }
      counted.reset();
      const bulkPage = harness.service.listRoomsPage({ limit: 500 });
      expect(bulkPage.rooms).toHaveLength(406);
      expect(counted.count()).toBe(counts[0]);
      expect(() => harness.service.listRoomsPage({ cursor: "not-a-cursor" })).toThrow(
        "Invalid room list cursor",
      );
    } finally {
      await harness.service.close();
      realDatabase.close();
    }
  });
});

describe("RoomService dispatch, updates, and streaming", () => {
  test("creates a dispatch session, enqueues one compact analysis job, and keeps dispatch out of normal broadcasts", async () => {
    const archived: string[] = [];
    const harness = createHarness({
      agents: [
        { id: "agent-a", title: "Agent A" },
        { id: "dispatch-1", title: "dispatch · Dispatch room" },
      ],
      createRoomDispatcher: async () => ({
        agentId: "dispatch-1",
        title: "dispatch · Dispatch room",
      }),
      archiveRoomDispatcher: async (agentId) => {
        archived.push(agentId);
      },
    });
    try {
      const room = await harness.service.createRoom({
        name: "Dispatch room",
        memberAgentIds: ["agent-a"],
        dispatch: { workspaceId: "workspace-1", cwd: "/repo" },
      });
      expect(room.members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: "dispatch-1", role: "dispatch", handle: "dispatch" }),
          expect.objectContaining({ agentId: "agent-a" }),
        ]),
      );
      expect(room.members.find((member) => member.agentId === "agent-a")?.role).toBeUndefined();

      await expect.poll(() => harness.delivery.enqueues.length, { timeout: 1_000 }).toBe(1);
      const dispatchPrompt = harness.delivery.enqueues[0]!;
      expect(dispatchPrompt.recipientId).toBe("dispatch-1");
      expect(dispatchPrompt.text).toContain("Newly added sessions");
      expect(dispatchPrompt.text).toContain("room_update_description");
      expect(dispatchPrompt.text).toContain("agent-a");
      expect(dispatchPrompt.text).not.toContain("More unread");
      expect(dispatchPrompt.text).toContain("expectedRevision from that read");

      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "A normal room message",
        poster: { kind: "human" },
      });
      await expect.poll(() => harness.delivery.enqueues.length, { timeout: 1_000 }).toBe(2);
      expect(harness.delivery.enqueues.slice(1).map((item) => item.recipientId)).toEqual([
        "agent-a",
      ]);
      await harness.service.deleteRoom(room.id);
      expect(archived).toEqual(["dispatch-1"]);
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("updates room metadata with revisions and restricts description edits to the dispatcher", async () => {
    const harness = createHarness({
      agents: [
        { id: "agent-a", title: "Agent A" },
        { id: "dispatch-1", title: "dispatch · Described room" },
      ],
      createRoomDispatcher: async () => ({
        agentId: "dispatch-1",
        title: "dispatch · Described room",
      }),
    });
    try {
      const room = await harness.service.createRoom({
        name: "Described room",
        description: "Initial notes",
        memberAgentIds: ["agent-a"],
        dispatch: { workspaceId: "workspace-1", cwd: "/repo" },
      });
      const human = await harness.service.updateRoom({
        roomId: room.id,
        name: "Renamed room",
        description: "Human-edited notes",
        expectedRevision: room.revision,
        updatedBy: "human",
      });
      expect(human).toMatchObject({
        name: "Renamed room",
        description: "Human-edited notes",
        purpose: "Human-edited notes",
      });
      expect(human.revision).toBe(room.revision + 1);

      await expect(
        harness.service.updateRoom({
          roomId: room.id,
          description: "Stale update",
          expectedRevision: room.revision,
        }),
      ).rejects.toThrow("changed before this edit was saved");
      await expect(
        harness.service.updateRoomDescriptionAsAgent({
          roomId: room.id,
          agentId: "agent-a",
          description: "Not allowed",
        }),
      ).rejects.toThrow("Only the room dispatch agent");

      const byDispatch = await harness.service.updateRoomDescriptionAsAgent({
        roomId: room.id,
        agentId: "dispatch-1",
        description: "Dispatch-maintained notes",
        expectedRevision: human.revision,
      });
      expect(byDispatch.description).toBe("Dispatch-maintained notes");
      expect(byDispatch.descriptionUpdatedBy).toBe("agent:dispatch-1");
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("streams a room turn, then auto-posts the final assistant reply without room_post", async () => {
    const harness = createHarness({
      agents: [{ id: "agent-a", title: "Agent A" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Streaming room",
        memberAgentIds: ["agent-a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "Please investigate",
        poster: { kind: "human" },
      });
      const prompt = harness.delivery.enqueues.at(-1)?.text ?? "";
      const match = /\[paseo-room-ref (\S+) (\S+)\]/.exec(prompt);
      expect(match?.[1]).toBe(room.id);
      const deliveryId = match![2]!;
      const timestamp = "2026-12-22T08:00:01.000Z";

      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp,
        event: {
          type: "timeline",
          provider: "codex",
          turnId: "turn-1",
          item: {
            type: "user_message",
            text: `${prompt}\nQuoted marker: [paseo-room-ref room_other delivery_other]`,
          },
        },
      });
      expect(harness.events.at(-1)).toMatchObject({
        type: "room.activity",
        payload: {
          roomId: room.id,
          activity: { agentId: "agent-a", phase: "thinking", deliveryId },
        },
      });

      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp,
        event: {
          type: "timeline",
          provider: "codex",
          turnId: "turn-1",
          item: { type: "assistant_message", text: "Hello " },
        },
      });
      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp,
        event: {
          type: "timeline",
          provider: "codex",
          turnId: "turn-1",
          item: { type: "assistant_message", text: "world" },
        },
      });
      expect(
        harness.events
          .filter((event) => event.type === "room.activity")
          .map((event) => event.payload.activity),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ phase: "streaming", text: "Hello world", deliveryId }),
        ]),
      );

      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp,
        event: { type: "turn_completed", provider: "codex", turnId: "turn-1" },
      });
      function agentReplyText() {
        for (const message of harness.service.inspectRoom({ roomId: room.id }).messages) {
          if (message.author.kind === "agent") return message.text;
        }
        return undefined;
      }
      await expect.poll(agentReplyText, { timeout: 10_000 }).toBe("Hello world");
      const finalMessage = harness.service
        .inspectRoom({ roomId: room.id })
        .messages.find((message) => message.author.kind === "agent");
      expect(finalMessage).toMatchObject({ deliveryId, replyToSeq: 2 });
      expect(harness.service.inspectRoom({ roomId: room.id }).activities).toBeUndefined();
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("clears a live activity when its member is removed", async () => {
    const harness = createHarness({
      agents: [{ id: "agent-a", title: "Agent A" }],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Removed streaming room",
        memberAgentIds: ["agent-a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "Please investigate",
        poster: { kind: "human" },
      });
      const prompt = harness.delivery.enqueues.at(-1)?.text ?? "";
      const deliveryId = /\[paseo-room-ref \S+ (\S+)\]/.exec(prompt)![1]!;
      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp: "2026-12-22T08:00:01.000Z",
        event: {
          type: "timeline",
          provider: "codex",
          turnId: "turn-1",
          item: { type: "user_message", text: prompt },
        },
      });

      await harness.service.removeMember({ roomId: room.id, agentId: "agent-a" });

      expect(
        harness.events.some(
          (event) =>
            event.type === "room.activity" &&
            event.payload.activity.deliveryId === deliveryId &&
            event.payload.activity.phase === "done",
        ),
      ).toBe(true);
      expect(harness.service.inspectRoom({ roomId: room.id }).activities).toBeUndefined();
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("keeps room delivery prompts compact and bounded", async () => {
    const harness = createHarness({
      agents: [
        { id: "agent-a", title: "Agent A with a long title" },
        { id: "agent-b", title: "Agent B with a long title" },
      ],
    });
    try {
      const room = await harness.service.createRoom({
        name: "Compact prompt room",
        description: "Keep this room description short.",
        memberAgentIds: ["agent-a", "agent-b"],
      });
      const longText = "x".repeat(5_000);
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: longText,
        poster: { kind: "human" },
      });
      const prompt = harness.delivery.enqueues.at(-1)?.text ?? "";
      expect(prompt).toContain("Room description: Keep this room description short.");
      expect(prompt).toContain("x".repeat(1_900));
      expect(prompt).not.toContain("x".repeat(2_100));
      expect(prompt).not.toContain("Members:");
      expect(prompt).not.toContain("Unread messages:");
      expect(prompt).not.toContain("Agent A with a long title");
      expect(prompt).not.toContain("Agent B with a long title");
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });

  test("replaces streamed activity with an explicit room_post without auto-posting a duplicate", async () => {
    const harness = createHarness({ agents: [{ id: "agent-a", title: "Agent A" }] });
    try {
      const room = await harness.service.createRoom({
        name: "Tool reply room",
        memberAgentIds: ["agent-a"],
      });
      await harness.service.postRoomMessage({
        roomId: room.id,
        text: "Please answer",
        poster: { kind: "human" },
      });
      const prompt = harness.delivery.enqueues.at(-1)?.text ?? "";
      const deliveryId = /\[paseo-room-ref \S+ (\S+)\]/.exec(prompt)![1]!;
      const timestamp = "2026-12-22T08:00:01.000Z";
      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp,
        event: {
          type: "timeline",
          provider: "codex",
          turnId: "turn-1",
          item: { type: "user_message", text: prompt },
        },
      });
      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp,
        event: {
          type: "timeline",
          provider: "codex",
          turnId: "turn-1",
          item: { type: "assistant_message", text: "Draft" },
        },
      });

      const posted = await harness.service.postRoomMessage({
        roomId: room.id,
        text: "Final from room_post",
        poster: { kind: "agent", agentId: "agent-a" },
      });
      expect(posted.message).toMatchObject({ text: "Final from room_post", deliveryId });
      expect(
        harness.events.some(
          (event) =>
            event.type === "room.activity" &&
            event.payload.activity.phase === "done" &&
            event.payload.activity.messageId === posted.message.id,
        ),
      ).toBe(true);

      harness.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-a",
        timestamp,
        event: { type: "turn_completed", provider: "codex", turnId: "turn-1" },
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const agentMessages = harness.service
        .inspectRoom({ roomId: room.id })
        .messages.filter((message) => message.author.kind === "agent");
      expect(agentMessages.map((message) => message.text)).toEqual(["Final from room_post"]);
      expect(harness.service.inspectRoom({ roomId: room.id }).activities).toBeUndefined();
    } finally {
      await harness.service.close();
      harness.database.close();
    }
  });
});
