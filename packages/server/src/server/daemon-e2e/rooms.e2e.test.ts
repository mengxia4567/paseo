import { DatabaseSync } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocket } from "ws";
import { describe, expect, test } from "vitest";
import type { RoomDetail, RoomSummary } from "@getpaseo/protocol/rooms/types";
import type { AgentSessionConfig, AgentPromptInput } from "../agent/agent-sdk-types.js";
import {
  SessionInboundMessageSchema,
  type ServerInfoStatusPayload,
  type SessionInboundMessage,
  type SessionOutboundMessage,
  type WSOutboundMessage,
} from "../messages.js";
import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../test-utils/daemon-test-context.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { ownerRequest } from "../test-utils/owner-request.js";
import { createTempDir } from "../../test-utils/temp-dir.js";

const ROOM_EVENTS = [
  "room.updated",
  "room.message",
  "room.members_updated",
  "room.mention",
  "room.deleted",
] as const;

class RoomPeer {
  readonly frames: WSOutboundMessage[] = [];
  serverInfo: ServerInfoStatusPayload | null = null;

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (data, binary) => {
      if (binary) return;
      const frame = JSON.parse(data.toString()) as WSOutboundMessage;
      this.frames.push(frame);
      if (
        frame.type === "session" &&
        frame.message.type === "status" &&
        frame.message.payload.status === "server_info"
      ) {
        this.serverInfo = frame.message.payload as ServerInfoStatusPayload;
      }
    });
  }

  static async connect(port: number, clientId: string): Promise<RoomPeer> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const peer = new RoomPeer(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    socket.send(
      JSON.stringify({
        type: "hello",
        clientType: "browser",
        clientId,
        protocolVersion: 1,
        appVersion: "0.23.0",
        capabilities: {
          owned_subscriptions: true,
          explicit_event_subscriptions: true,
        },
      }),
    );
    await peer.waitForMessage(
      (message) => message.type === "status" && message.payload.status === "server_info",
    );
    return peer;
  }

  get messages(): SessionOutboundMessage[] {
    return this.frames.flatMap((frame) => (frame.type === "session" ? [frame.message] : []));
  }

  async subscribeRoomEvents(): Promise<void> {
    await this.request(
      {
        type: "session.events.set_subscription.request",
        requestId: "subscribe-room-events",
        events: [...ROOM_EVENTS],
        notifications: true,
      },
      "session.events.set_subscription.response",
    );
  }

  async request<T extends SessionOutboundMessage["type"]>(
    message: SessionInboundMessage & { requestId: string },
    responseType: T,
  ): Promise<Extract<SessionOutboundMessage, { type: T }>> {
    this.socket.send(
      JSON.stringify({
        type: "session",
        message: SessionInboundMessageSchema.parse(message),
      }),
    );
    const response = await this.waitForMessage(
      (candidate) =>
        candidate.type === responseType &&
        "payload" in candidate &&
        typeof candidate.payload === "object" &&
        candidate.payload !== null &&
        "requestId" in candidate.payload &&
        candidate.payload.requestId === message.requestId,
    );
    return response as Extract<SessionOutboundMessage, { type: T }>;
  }

  async waitForMessage(
    predicate: (message: SessionOutboundMessage) => boolean,
    timeoutMs = 10_000,
  ): Promise<SessionOutboundMessage> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.messages.find(predicate);
      if (found) return found;
      await sleep(10);
    }
    throw new Error(`Timed out waiting for room websocket message after ${timeoutMs}ms`);
  }

  close(): void {
    this.socket.terminate();
  }
}

interface CapturedPrompt {
  provider: "codex" | "claude" | "opencode";
  title: string | undefined;
  text: string;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function promptText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") return prompt;
  return prompt
    .flatMap((block) => (block.type === "text" && !("mimeType" in block) ? [block.text] : []))
    .join("\n");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function queryRows<T>(
  paseoHome: string,
  sql: string,
  ...params: Array<string | number | null>
): T[] {
  const database = new DatabaseSync(join(paseoHome, "paseo.db"));
  try {
    return database.prepare(sql).all(...params) as T[];
  } finally {
    database.close();
  }
}

function queryCount(
  paseoHome: string,
  sql: string,
  ...params: Array<string | number | null>
): number {
  return queryRows<{ count: number }>(paseoHome, sql, ...params)[0]?.count ?? 0;
}

async function waitForPrompt(
  prompts: CapturedPrompt[],
  predicate: (prompt: CapturedPrompt) => boolean,
  timeout = 10_000,
): Promise<CapturedPrompt> {
  await expect.poll(() => prompts.find(predicate), { timeout }).toBeDefined();
  return prompts.find(predicate)!;
}

async function waitForAgentIdle(
  client: DaemonTestContext["client"],
  agentId: string,
): Promise<void> {
  await expect
    .poll(async () => (await client.fetchAgent(agentId))?.agent.status, { timeout: 10_000 })
    .toBe("idle");
}

function roomFrom<T extends "room.create.response" | "room.inspect.response">(
  response: Extract<SessionOutboundMessage, { type: T }>,
): RoomDetail {
  const room = response.payload.room;
  if (!room) throw new Error(response.payload.error ?? "Room response did not include a room");
  return room as RoomDetail;
}

function roomHasMember(room: RoomSummary, agentId: string): boolean {
  return room.members.some((member) => member.agentId === agentId);
}

function roomsIncludeMember(rooms: readonly RoomSummary[], agentId: string): boolean {
  return rooms.some((room) => roomHasMember(room, agentId));
}

function summaryFrom(
  response: Extract<
    SessionOutboundMessage,
    {
      type:
        | "room.add_member.response"
        | "room.remove_member.response"
        | "room.set_paused.response"
        | "room.mark_seen.response";
    }
  >,
): RoomSummary {
  const room = response.payload.room;
  if (!room) throw new Error(response.payload.error ?? "Room response did not include a room");
  return room;
}

describe("native rooms daemon e2e", () => {
  test("two agents in different workspaces exchange room posts with queueing, mentions, pause/resume, and lifecycle cleanup", async () => {
    const cwdA = await createTempDir("paseo-rooms-alpha-");
    const cwdB = await createTempDir("paseo-rooms-beta-");
    const prompts: CapturedPrompt[] = [];
    let activeHold: { token: string; gate: Deferred<void> } | null = null;
    let holdCount = 0;
    const record =
      (provider: CapturedPrompt["provider"]) =>
      (prompt: AgentPromptInput, config: AgentSessionConfig) => {
        prompts.push({
          provider,
          title: config.title ?? undefined,
          text: promptText(prompt),
        });
      };
    const codexClient = createTestAgentClient("codex", {
      onStartTurn: record("codex"),
      beforeTurnComplete: async (prompt) => {
        if (activeHold && promptText(prompt).includes(activeHold.token)) {
          await activeHold.gate.promise;
        }
      },
    });
    const claudeClient = createTestAgentClient("claude", { onStartTurn: record("claude") });
    let ctx: DaemonTestContext | undefined;
    let peer: RoomPeer | undefined;
    let mcp: McpClient | undefined;
    try {
      ctx = await createDaemonTestContext({
        agentClients: {
          codex: codexClient,
          claude: claudeClient,
          opencode: createTestAgentClient("opencode"),
        },
      });
      const alpha = await ctx.client.createAgent({
        provider: "codex",
        cwd: cwdA,
        title: "Alpha",
        modeId: "full-access",
      });
      const beta = await ctx.client.createAgent({
        provider: "claude",
        cwd: cwdB,
        title: "Beta",
        modeId: "full-access",
      });
      if (alpha.workspaceId && beta.workspaceId) {
        expect(alpha.workspaceId).not.toBe(beta.workspaceId);
      }

      peer = await RoomPeer.connect(ctx.daemon.port, "rooms-e2e-human");
      expect(peer.serverInfo?.features?.rooms).toBe(true);
      expect(peer.serverInfo?.features?.roomsPagination).toBe(true);
      expect(peer.serverInfo?.features?.roomsScopedEvents).toBe(true);
      await peer.subscribeRoomEvents();

      const created = roomFrom(
        await peer.request(
          {
            type: "room.create.request",
            requestId: "create-human-room",
            name: "Cross-workspace room",
            memberAgentIds: [alpha.id, beta.id],
          },
          "room.create.response",
        ),
      );
      expect(created.members.map((member) => member.handle)).toEqual(["alpha", "beta"]);
      const missingMember = await peer.request(
        {
          type: "room.add_member.request",
          requestId: "missing-member",
          roomId: created.id,
          agentId: "missing-agent-id",
        },
        "room.add_member.response",
      );
      expect(missingMember.payload).toMatchObject({
        room: null,
        error: "Agent not found: missing-agent-id",
        errorCode: "agent_not_found",
      });

      const humanPost = await peer.request(
        {
          type: "room.post.request",
          requestId: "human-post",
          roomId: created.id,
          text: "hello from human",
          clientMessageId: "human-post-1",
        },
        "room.post.response",
      );
      expect(humanPost.payload.error).toBeNull();
      expect(humanPost.payload.message?.author).toEqual({ kind: "human" });
      const alphaHuman = await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "codex" && prompt.text.includes("hello from human"),
      );
      const betaHuman = await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "claude" && prompt.text.includes("hello from human"),
      );
      for (const prompt of [alphaHuman, betaHuman]) {
        expect(prompt.text).toContain(created.id);
        expect(prompt.text).toContain("room_post");
        expect(prompt.text).not.toContain('kind="agent-message"');
      }
      await peer.waitForMessage(
        (message) =>
          message.type === "room.message" &&
          message.payload.message.id === humanPost.payload.message?.id,
      );

      await waitForAgentIdle(ctx.client, alpha.id);
      const queueGate = createDeferred<void>();
      const holdToken = `HOLD_TURN_${++holdCount}`;
      activeHold = { token: holdToken, gate: queueGate };
      await ctx.client.sendMessage(alpha.id, holdToken);
      await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "codex" && prompt.text.includes(holdToken),
      );
      await peer.request(
        {
          type: "room.post.request",
          requestId: "queued-room-post",
          roomId: created.id,
          text: "queued while alpha works",
        },
        "room.post.response",
      );
      await waitForPrompt(
        prompts,
        (prompt) =>
          prompt.provider === "claude" && prompt.text.includes("queued while alpha works"),
      );
      expect(
        prompts.some(
          (prompt) =>
            prompt.provider === "codex" && prompt.text.includes("queued while alpha works"),
        ),
      ).toBe(false);
      queueGate.resolve();
      activeHold = null;
      await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "codex" && prompt.text.includes("queued while alpha works"),
      );

      mcp = new McpClient({ name: "rooms-e2e-agent", version: "0.0.0" });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(
            `http://127.0.0.1:${ctx.daemon.port}/_internal/mcp/agents?callerAgentId=${beta.id}`,
          ),
          { requestInit: ownerRequest(ctx.daemon.ownerEndpoint!) },
        ),
      );
      const startedByBeta = await mcp.callTool({
        name: "room_start",
        arguments: { name: "Agent-created room", memberAgentIds: [alpha.id] },
      });
      expect(startedByBeta.isError).not.toBe(true);
      const agentRoom = (startedByBeta.structuredContent as { room: RoomSummary }).room;
      expect(agentRoom.members.map((member) => member.agentId).sort()).toEqual(
        [alpha.id, beta.id].sort(),
      );
      const alphaHandle = agentRoom.members.find((member) => member.agentId === alpha.id)!.handle;

      const agentPost = await mcp.callTool({
        name: "room_post",
        arguments: {
          roomId: agentRoom.id,
          text: `@${alphaHandle} agent ping`,
        },
      });
      expect(agentPost.isError).not.toBe(true);
      expect(agentPost.structuredContent).toMatchObject({
        message: { author: { kind: "agent", agentId: beta.id } },
      });
      const agentPrompt = await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "codex" && prompt.text.includes("agent ping"),
      );
      expect(agentPrompt.text).toContain('kind="agent-message"');
      expect(agentPrompt.text).toContain(`source-agent-id="${beta.id}"`);
      expect(
        prompts.some(
          (prompt) =>
            prompt.provider === "claude" &&
            prompt.text.includes("agent ping") &&
            prompt.text.includes(agentRoom.id),
        ),
      ).toBe(false);

      const humanMention = await mcp.callTool({
        name: "room_post",
        arguments: { roomId: agentRoom.id, text: "@human please review" },
      });
      expect(humanMention.isError).not.toBe(true);
      expect(humanMention.structuredContent).toMatchObject({
        room: { unreadMentionCount: 1 },
      });
      await peer.waitForMessage(
        (message) =>
          message.type === "room.mention" &&
          message.payload.roomId === agentRoom.id &&
          message.payload.message.text.includes("@human"),
      );
      const markedSeen = summaryFrom(
        await peer.request(
          {
            type: "room.mark_seen.request",
            requestId: "mark-agent-room-seen",
            roomId: agentRoom.id,
          },
          "room.mark_seen.response",
        ),
      );
      expect(markedSeen.unreadMentionCount).toBe(0);

      const paused = summaryFrom(
        await peer.request(
          {
            type: "room.set_paused.request",
            requestId: "pause-room",
            roomId: created.id,
            paused: true,
          },
          "room.set_paused.response",
        ),
      );
      expect(paused.paused).toBe("manual");
      await peer.request(
        {
          type: "room.post.request",
          requestId: "paused-room-post",
          roomId: created.id,
          text: "missed during pause",
        },
        "room.post.response",
      );
      expect(
        queryCount(
          ctx.daemon.paseoHome,
          "SELECT COUNT(*) AS count FROM agent_message_queue_items WHERE text_json LIKE ?",
          "%missed during pause%",
        ),
      ).toBe(0);
      expect(prompts.some((prompt) => prompt.text.includes("missed during pause"))).toBe(false);

      const resumed = summaryFrom(
        await peer.request(
          {
            type: "room.set_paused.request",
            requestId: "resume-room",
            roomId: created.id,
            paused: false,
          },
          "room.set_paused.response",
        ),
      );
      expect(resumed.paused).toBe("none");
      await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "codex" && prompt.text.includes("missed during pause"),
      );
      await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "claude" && prompt.text.includes("missed during pause"),
      );

      await waitForAgentIdle(ctx.client, alpha.id);
      const archiveGate = createDeferred<void>();
      const archiveHoldToken = `HOLD_TURN_${++holdCount}`;
      activeHold = { token: archiveHoldToken, gate: archiveGate };
      await ctx.client.sendMessage(alpha.id, archiveHoldToken);
      await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "codex" && prompt.text.includes(archiveHoldToken),
      );
      await peer.request(
        {
          type: "room.post.request",
          requestId: "archive-pending-post",
          roomId: created.id,
          text: "pending archive cleanup",
        },
        "room.post.response",
      );
      await expect
        .poll(
          () =>
            queryCount(
              ctx!.daemon.paseoHome,
              "SELECT COUNT(*) AS count FROM agent_message_queue_items " +
                "WHERE recipient_id = ? AND id_json LIKE '%room-delivery%'",
              alpha.id,
            ),
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0);

      await ctx.client.archiveAgent(alpha.id);
      await waitForPrompt(
        prompts,
        (prompt) => prompt.provider === "claude" && prompt.text.includes("pending archive cleanup"),
      );
      await peer.waitForMessage(
        (message) =>
          message.type === "room.members_updated" &&
          message.payload.roomId === created.id &&
          !roomHasMember(message.payload.room, alpha.id),
      );
      const roomsAfterArchive = await peer.request(
        { type: "room.list.request", requestId: "list-after-archive" },
        "room.list.response",
      );
      expect(roomsIncludeMember(roomsAfterArchive.payload.rooms, alpha.id)).toBe(false);
      expect(
        queryCount(
          ctx.daemon.paseoHome,
          "SELECT COUNT(*) AS count FROM room_members WHERE agent_id = ?",
          alpha.id,
        ),
      ).toBe(0);
      expect(
        queryCount(
          ctx.daemon.paseoHome,
          "SELECT COUNT(*) AS count FROM room_deliveries WHERE agent_id = ?",
          alpha.id,
        ),
      ).toBe(0);
      expect(
        queryCount(
          ctx.daemon.paseoHome,
          "SELECT COUNT(*) AS count FROM agent_message_queue_items " +
            "WHERE recipient_id = ? AND id_json LIKE '%room-delivery%'",
          alpha.id,
        ),
      ).toBe(0);
      archiveGate.resolve();
      activeHold = null;
      expect(
        prompts.some(
          (prompt) =>
            prompt.provider === "codex" && prompt.text.includes("pending archive cleanup"),
        ),
      ).toBe(false);

      await ctx.client.deleteAgent(beta.id);
      const roomsAfterDelete = await peer.request(
        { type: "room.list.request", requestId: "list-after-delete" },
        "room.list.response",
      );
      expect(roomsIncludeMember(roomsAfterDelete.payload.rooms, beta.id)).toBe(false);
      expect(
        queryCount(
          ctx.daemon.paseoHome,
          "SELECT COUNT(*) AS count FROM room_members WHERE agent_id = ?",
          beta.id,
        ),
      ).toBe(0);
      expect(
        queryCount(
          ctx.daemon.paseoHome,
          "SELECT COUNT(*) AS count FROM room_deliveries WHERE agent_id = ?",
          beta.id,
        ),
      ).toBe(0);
    } finally {
      activeHold?.gate.resolve();
      await mcp?.close().catch(() => undefined);
      peer?.close();
      await ctx?.cleanup().catch(() => undefined);
    }
  }, 60_000);

  test("persists rooms, membership, pause state, messages, and unread mentions across daemon restart", async () => {
    const root = await createTempDir("paseo-rooms-restart-home-");
    const workDir = await createTempDir("paseo-rooms-restart-work-");
    let ctx = await createDaemonTestContext({
      paseoHomeRoot: root,
      workDir,
      cleanup: false,
    });
    let peer: RoomPeer | undefined;
    let mcp: McpClient | undefined;
    let roomId = "";
    try {
      await mkdir(join(workDir, "alpha"), { recursive: true });
      await mkdir(join(workDir, "beta"), { recursive: true });
      const alpha = await ctx.client.createAgent({
        provider: "codex",
        cwd: join(workDir, "alpha"),
        title: "Restart Alpha",
      });
      const beta = await ctx.client.createAgent({
        provider: "claude",
        cwd: join(workDir, "beta"),
        title: "Restart Beta",
      });
      peer = await RoomPeer.connect(ctx.daemon.port, "rooms-restart-peer-1");
      await peer.subscribeRoomEvents();
      const created = roomFrom(
        await peer.request(
          {
            type: "room.create.request",
            requestId: "restart-create",
            name: "Restart room",
            purpose: "Survive daemon restart",
            memberAgentIds: [alpha.id, beta.id],
          },
          "room.create.response",
        ),
      );
      roomId = created.id;
      summaryFrom(
        await peer.request(
          {
            type: "room.set_paused.request",
            requestId: "restart-pause",
            roomId,
            paused: true,
          },
          "room.set_paused.response",
        ),
      );
      await peer.request(
        {
          type: "room.post.request",
          requestId: "restart-human-post",
          roomId,
          text: "persisted while paused",
        },
        "room.post.response",
      );
      mcp = new McpClient({ name: "rooms-restart-agent", version: "0.0.0" });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(
            `http://127.0.0.1:${ctx.daemon.port}/_internal/mcp/agents?callerAgentId=${beta.id}`,
          ),
          { requestInit: ownerRequest(ctx.daemon.ownerEndpoint!) },
        ),
      );
      const mention = await mcp.callTool({
        name: "room_post",
        arguments: { roomId, text: "@human persisted mention" },
      });
      expect(mention.isError).not.toBe(true);
      expect(mention.structuredContent).toMatchObject({
        room: { unreadMentionCount: 1 },
      });

      await mcp.close();
      mcp = undefined;
      peer.close();
      peer = undefined;
      await ctx.cleanup();
      ctx = await createDaemonTestContext({
        paseoHomeRoot: root,
        workDir,
        cleanup: false,
      });

      peer = await RoomPeer.connect(ctx.daemon.port, "rooms-restart-peer-2");
      expect(peer.serverInfo?.features?.rooms).toBe(true);
      const inspected = roomFrom(
        await peer.request(
          {
            type: "room.inspect.request",
            requestId: "restart-inspect",
            roomId,
          },
          "room.inspect.response",
        ),
      );
      expect(inspected).toMatchObject({
        id: roomId,
        name: "Restart room",
        purpose: "Survive daemon restart",
        paused: "manual",
        unreadMentionCount: 1,
      });
      expect(inspected.members.map((member) => member.agentId).sort()).toEqual(
        [alpha.id, beta.id].sort(),
      );
      expect(inspected.messages.map((message) => message.text)).toEqual(
        expect.arrayContaining([
          "Room created with @restart-alpha, @restart-beta.",
          "Room paused.",
          "persisted while paused",
          "@human persisted mention",
        ]),
      );
      expect(
        inspected.messages.find(
          (message) => message.text === "Room created with @restart-alpha, @restart-beta.",
        ),
      ).toMatchObject({ systemEvent: { code: "room_created" } });
      expect(inspected.messages.find((message) => message.text === "Room paused.")).toMatchObject({
        systemEvent: { code: "room_paused" },
      });
      const seen = summaryFrom(
        await peer.request(
          {
            type: "room.mark_seen.request",
            requestId: "restart-seen",
            roomId,
          },
          "room.mark_seen.response",
        ),
      );
      expect(seen.unreadMentionCount).toBe(0);
    } finally {
      await mcp?.close().catch(() => undefined);
      peer?.close();
      await ctx.cleanup().catch(() => undefined);
    }
  }, 60_000);
});
