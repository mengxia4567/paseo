import { join } from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import type { AgentManager, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import type { AgentMessageDelivery } from "../agent/agent-messages/index.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { roomsSchema } from "./schema.js";
import { createSqliteRoomStore } from "./internal/sqlite-store.js";
import { RoomService } from "./service.js";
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
}

class FakeRoomDelivery implements Pick<AgentMessageDelivery, "enqueue" | "withdraw"> {
  readonly enqueues: EnqueueInput[] = [];
  readonly attempts: EnqueueInput[] = [];
  readonly withdraws: Array<{ recipientId: string; messageId: string }> = [];
  failuresRemaining = 0;
  autoDeliver: ((message: EnqueueInput) => void | Promise<void>) | null = null;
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
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error("Agent message queue unavailable");
    }
    const receipt: EnqueueReceipt = {
      status: "queued",
      messageId: id,
      activeTurnBehavior: "queue",
      guidance: "queued",
      dispatched: Promise.resolve("turn_started" as const),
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
    this.withdraws.push({ recipientId, messageId });
    this.active.delete(messageId);
    return { status: "not_found" as const };
  }
}

interface RoomHarness {
  database: DaemonDatabase;
  delivery: FakeRoomDelivery;
  events: RoomEvent[];
  service: RoomService;
  setAgents: (...agents: FakeAgent[]) => void;
}

function createHarness(
  input: {
    database?: DaemonDatabase;
    agents?: FakeAgent[];
    autoDeliver?: boolean;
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
  const setAgents = (...next: FakeAgent[]) => {
    agents.clear();
    for (const agent of next) agents.set(agent.id, agent);
  };
  setAgents(...(input.agents ?? []));
  const agentManager = {
    getAgent: (id: string) => {
      const agent = agents.get(id);
      if (!agent) return null;
      return {
        id: agent.id,
        config: { title: agent.title },
        internal: agent.internal,
        background: agent.background,
      } as unknown as ManagedAgent;
    },
  } as unknown as Pick<AgentManager, "getAgent">;
  const agentStorage = {
    get: async (id: string) => {
      const agent = agents.get(id);
      if (!agent) return null;
      return {
        id: agent.id,
        title: agent.title,
        internal: agent.internal,
        background: agent.background,
        archivedAt: agent.archivedAt ?? null,
      } as unknown as StoredAgentRecord;
    },
  } as unknown as Pick<AgentStorage, "get">;
  const delivery = new FakeRoomDelivery();
  const events: RoomEvent[] = [];
  const service = new RoomService({
    store: createSqliteRoomStore(database),
    agentManager,
    agentStorage,
    delivery: () => delivery,
    logger,
    now: () => "2026-12-22T08:00:00.000Z",
  });
  service.subscribe((event) => events.push(event));
  if (input.autoDeliver) {
    delivery.autoDeliver = async (message) => {
      if (message.fingerprint) await service.handleDeliveryDelivered(message.fingerprint);
    };
  }
  return { database, delivery, events, service, setAgents };
}

function tempDatabasePath(): string {
  return join(createTempDirSync("paseo-rooms-"), "paseo.db");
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
      expect(harness.service.markSeen({ roomId: created.id }).unreadMentionCount).toBe(0);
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
      expect(harness.delivery.enqueues.map((item) => item.recipientId).sort()).toEqual([
        "a",
        "b",
        "c",
      ]);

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
