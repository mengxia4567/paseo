import pino from "pino";
import { describe, expect, test } from "vitest";
import type { AgentManager, ManagedAgent } from "../agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent-storage.js";
import type { AgentMessageDelivery } from "../agent-messages/index.js";
import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import type { BrowserToolsBroker } from "../../browser-tools/broker.js";
import type { ChangeRequestWatches } from "../change-request-watches/index.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { openDaemonDatabase } from "../../database/index.js";
import { createSqliteRoomStore } from "../../rooms/internal/sqlite-store.js";
import { roomsSchema } from "../../rooms/schema.js";
import { RoomService } from "../../rooms/service.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./paseo-tools.js";

const logger = pino({ level: "silent" });

type EnqueueInput = Parameters<AgentMessageDelivery["enqueue"]>[0];
type EnqueueReceipt = Awaited<ReturnType<AgentMessageDelivery["enqueue"]>>;

class RecordingDelivery implements Pick<AgentMessageDelivery, "enqueue" | "withdraw"> {
  readonly enqueues: EnqueueInput[] = [];

  async enqueue(message: EnqueueInput): Promise<EnqueueReceipt> {
    this.enqueues.push(message);
    return {
      status: "queued",
      messageId: message.messageId ?? "generated",
      activeTurnBehavior: "queue",
      guidance: "queued",
      dispatched: Promise.resolve("turn_started" as const),
    };
  }

  async withdraw() {
    return { status: "not_found" as const };
  }
}

interface TestAgent {
  id: string;
  title: string;
  background?: boolean;
  internal?: boolean;
  archivedAt?: string | null;
  labels?: Record<string, string>;
}

function createRoomToolHarness() {
  const agents = new Map<string, TestAgent>([
    ["agent-a", { id: "agent-a", title: "Alpha" }],
    ["agent-b", { id: "agent-b", title: "Beta" }],
    ["agent-c", { id: "agent-c", title: "Gamma" }],
    ["agent-bg", { id: "agent-bg", title: "Background", background: true }],
    ["agent-internal", { id: "agent-internal", title: "Internal", internal: true }],
    [
      "agent-archived",
      { id: "agent-archived", title: "Archived", archivedAt: "2026-12-01T00:00:00.000Z" },
    ],
    [
      "agent-delegated",
      {
        id: "agent-delegated",
        title: "Delegated",
        labels: { [PARENT_AGENT_ID_LABEL]: "agent-a" },
      },
    ],
  ]);
  const agentManager = {
    getAgent: (id: string) => {
      const agent = agents.get(id);
      if (!agent) return null;
      return {
        id: agent.id,
        config: { title: agent.title },
        background: agent.background,
        internal: agent.internal,
        labels: agent.labels ?? {},
      } as unknown as ManagedAgent;
    },
    listAgents: () =>
      [...agents.values()].map(
        (agent) =>
          ({
            id: agent.id,
            config: { title: agent.title },
            background: agent.background,
            internal: agent.internal,
            labels: agent.labels ?? {},
          }) as unknown as ManagedAgent,
      ),
    getPluginTools: () => [],
    executePluginTool: async () => ({ text: "ok" }),
    effectiveOptionsFor: (_provider: string, own?: Record<string, unknown>) => own ?? {},
    resolveCapabilitiesFor: () => null,
    getAgentBackgroundWorkSummary: () => undefined,
    getAgentWaitingOn: () => 0,
    getAgentLocalWaitingOn: () => 0,
    canSteer: () => false,
  } as unknown as AgentManager;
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
        labels: agent.labels ?? {},
      } as unknown as StoredAgentRecord;
    },
    listActive: async () => [],
  } as unknown as AgentStorage;
  const providerSnapshotManager = {
    getSnapshot: () => [],
  } as unknown as ProviderSnapshotManager;
  const browserToolsBroker = {
    listBrowserHosts: () => [],
  } as unknown as BrowserToolsBroker;
  const changeRequestWatches = {
    subscribe: async () => ({}),
    unsubscribe: async () => ({ url: "", removed: true }),
  } as unknown as ChangeRequestWatches;
  const database = openDaemonDatabase({
    path: ":memory:",
    modules: [roomsSchema],
    logger,
  });
  const delivery = new RecordingDelivery();
  const rooms = new RoomService({
    store: createSqliteRoomStore(database),
    agentManager,
    agentStorage,
    delivery: () => delivery,
    logger,
    now: () => "2026-12-22T08:00:00.000Z",
  });
  const deps = (
    callerAgentId: string | undefined,
    overrides: Partial<PaseoToolHostDependencies> = {},
  ): PaseoToolHostDependencies => ({
    agentManager,
    agentStorage,
    providerSnapshotManager,
    projectConfigStore: createTestProjectConfigStore(),
    browserToolsBroker,
    changeRequestWatches,
    rooms,
    logger,
    ...(callerAgentId ? { callerAgentId } : {}),
    ...overrides,
  });
  return { database, delivery, rooms, deps };
}

describe("native room agent tools", () => {
  test("respects daemon tool gates, the rooms group, provider policy, permissions, and background exclusion", async () => {
    const harness = createRoomToolHarness();
    try {
      const defaults = createPaseoToolCatalog(harness.deps("agent-a"));
      expect(defaults.getTool("room_start")).toMatchObject({ group: "rooms", scope: "agent" });
      expect(defaults.getTool("room_post")).toBeDefined();
      expect(defaults.getTool("room_read")).toBeDefined();
      expect(defaults.getTool("room_update_description")).toBeDefined();

      const disabledMaster = createPaseoToolCatalog(
        harness.deps("agent-a", {
          toolsConfig: {
            enabled: false,
            groups: {
              orchestration: true,
              rooms: true,
              schedules: true,
              changeRequests: true,
              browser: false,
            },
          },
        }),
      );
      expect(disabledMaster.getTool("room_start")).toBeUndefined();

      const disabledGroup = createPaseoToolCatalog(
        harness.deps("agent-a", {
          toolsConfig: {
            enabled: true,
            groups: {
              orchestration: true,
              rooms: false,
              schedules: true,
              changeRequests: true,
              browser: false,
            },
          },
        }),
      );
      expect(disabledGroup.getTool("room_start")).toBeUndefined();
      expect(disabledGroup.getTool("room_read")).toBeUndefined();
      expect(disabledGroup.getTool("room_update_description")).toBeUndefined();

      const providerDisabled = createPaseoToolCatalog(
        harness.deps("agent-a", { paseoToolPolicy: { enabled: false } }),
      );
      expect(providerDisabled.getTool("room_start")).toBeUndefined();

      const sparseDisabled = createPaseoToolCatalog(
        harness.deps("agent-a", { paseoToolPolicy: { disabledTools: ["room_post"] } }),
      );
      expect(sparseDisabled.getTool("room_start")).toBeDefined();
      expect(sparseDisabled.getTool("room_post")).toBeUndefined();
      expect(sparseDisabled.getTool("room_read")).toBeDefined();

      const readOnly = createPaseoToolCatalog(
        harness.deps("agent-a", { allowedPermissions: new Set(["workspace.read"]) }),
      );
      expect(readOnly.getTool("room_read")).toBeDefined();
      expect(readOnly.getTool("room_start")).toBeUndefined();
      expect(readOnly.getTool("room_post")).toBeUndefined();
      expect(readOnly.getTool("room_update_description")).toBeUndefined();

      const background = createPaseoToolCatalog(harness.deps("agent-bg"));
      expect(background.getTool("room_start")).toBeUndefined();
      expect(background.getTool("room_post")).toBeUndefined();
      expect(background.getTool("room_read")).toBeUndefined();
      expect(background.getTool("room_update_description")).toBeUndefined();

      const delegated = createPaseoToolCatalog(harness.deps("agent-delegated"));
      expect(delegated.getTool("room_start")).toBeUndefined();
      expect(delegated.getTool("room_post")).toBeUndefined();
      expect(delegated.getTool("room_read")).toBeUndefined();
      expect(delegated.getTool("room_update_description")).toBeUndefined();

      const topLevel = createPaseoToolCatalog(harness.deps(undefined));
      expect(topLevel.getTool("room_start")).toBeUndefined();
    } finally {
      await harness.rooms.close();
      harness.database.close();
    }
  });

  test("derives caller identity from server context and enforces room membership", async () => {
    const harness = createRoomToolHarness();
    try {
      const catalogA = createPaseoToolCatalog(harness.deps("agent-a"));
      expect(catalogA.getTool("room_read")?.description).toContain(
        "advances the cursor only across the contiguous returned messages",
      );
      for (const invalid of ["agent-bg", "agent-internal", "agent-archived", "agent-delegated"]) {
        await expect(
          catalogA.executeTool("room_start", {
            name: `Invalid member ${invalid}`,
            memberAgentIds: [invalid],
          }),
        ).rejects.toThrow();
      }
      for (let index = 0; index < 11; index += 1) {
        const created = await catalogA.executeTool("room_start", {
          name: `Agent-created room ${index}`,
        });
        expect(created.isError).not.toBe(true);
      }
      const started = await catalogA.executeTool("room_start", {
        name: "Identity room",
        memberAgentIds: ["agent-b"],
        agentId: "agent-c",
        author: { kind: "agent", agentId: "agent-c" },
      });
      expect(started.isError).not.toBe(true);
      const startedRoom = (
        started.structuredContent as { room: { id: string; members: Array<{ agentId: string }> } }
      ).room;
      expect(startedRoom.members.map((member) => member.agentId)).toEqual(["agent-a", "agent-b"]);

      const posted = await catalogA.executeTool("room_post", {
        roomId: startedRoom.id,
        text: "@beta identity comes from context",
        agentId: "agent-c",
        author: { kind: "agent", agentId: "agent-c" },
      });
      expect(posted.isError).not.toBe(true);
      expect(posted.structuredContent).toMatchObject({
        message: {
          author: {
            kind: "agent",
            agentId: "agent-a",
            handle: "alpha",
            title: "Alpha",
          },
        },
      });
      expect(harness.delivery.enqueues).toHaveLength(1);
      expect(harness.delivery.enqueues[0]).toMatchObject({
        recipientId: "agent-b",
        source: { kind: "agent-message", agentId: "agent-a", title: "Alpha" },
        activeTurnBehavior: "queue",
      });

      const read = await catalogA.executeTool("room_read", { roomId: startedRoom.id });
      expect(read.structuredContent).toMatchObject({
        room: {
          id: startedRoom.id,
          readMode: "unread",
          hasMoreUnread: false,
          messages: expect.arrayContaining([
            expect.objectContaining({ text: "@beta identity comes from context" }),
          ]),
        },
      });

      const catalogC = createPaseoToolCatalog(harness.deps("agent-c"));
      await expect(
        catalogC.executeTool("room_post", { roomId: startedRoom.id, text: "not a member" }),
      ).rejects.toThrow("not a member");
      await expect(catalogC.executeTool("room_read", { roomId: startedRoom.id })).rejects.toThrow(
        "not a member",
      );
      await expect(
        catalogA.executeTool("room_update_description", {
          roomId: startedRoom.id,
          description: "Not allowed for a regular member",
        }),
      ).rejects.toThrow("Only the room dispatch agent");
    } finally {
      await harness.rooms.close();
      harness.database.close();
    }
  });

  test("room_read pages contiguous unread messages and treats beforeSeq as history", async () => {
    const harness = createRoomToolHarness();
    try {
      const catalog = createPaseoToolCatalog(harness.deps("agent-a"));
      const started = await catalog.executeTool("room_start", {
        name: "Read pages",
        memberAgentIds: ["agent-b"],
      });
      const roomId = (started.structuredContent as { room: { id: string } }).room.id;
      for (let index = 1; index <= 4; index += 1) {
        await harness.rooms.postRoomMessage({
          roomId,
          text: `human-${index}`,
          poster: { kind: "human" },
        });
      }

      const first = await catalog.executeTool("room_read", { roomId, limit: 2 });
      const firstRoom = (
        first.structuredContent as {
          room: {
            messages: Array<{ text: string }>;
            readMode: string;
            readCursor: number;
            hasMoreUnread: boolean;
          };
        }
      ).room;
      expect(firstRoom.messages.map((message) => message.text)).toEqual(["human-1", "human-2"]);
      expect(firstRoom).toMatchObject({
        readMode: "unread",
        readCursor: 3,
        hasMoreUnread: true,
      });

      const history = await catalog.executeTool("room_read", {
        roomId,
        beforeSeq: 4,
        limit: 1,
      });
      expect(history.structuredContent).toMatchObject({
        room: {
          messages: [expect.objectContaining({ text: "human-2" })],
          readMode: "history",
          readCursor: 3,
        },
      });

      const second = await catalog.executeTool("room_read", { roomId, limit: 2 });
      expect(second.structuredContent).toMatchObject({
        room: {
          messages: [
            expect.objectContaining({ text: "human-3" }),
            expect.objectContaining({ text: "human-4" }),
          ],
          readMode: "unread",
          readCursor: 5,
          hasMoreUnread: false,
        },
      });
    } finally {
      await harness.rooms.close();
      harness.database.close();
    }
  });
});
