import { describe, expect, test } from "vitest";
import type { RoomDetail, RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";
import type { DaemonEvent } from "./daemon-client-core.js";

const MEMBER = {
  agentId: "agent_impl",
  handle: "impl",
  title: "Implementer",
  joinedAt: "2026-12-22T06:00:00.000Z",
};

const MESSAGE: RoomMessage = {
  id: "msg_1",
  roomId: "room_1",
  seq: 1,
  author: { kind: "human" },
  text: "Start here",
  createdAt: "2026-12-22T06:01:00.000Z",
};

const SUMMARY: RoomSummary = {
  id: "room_1",
  name: "Feature 1",
  purpose: "Wait for feature 2",
  paused: "none",
  members: [MEMBER],
  unreadMentionCount: 0,
  lastMessage: MESSAGE,
  createdAt: "2026-12-22T06:00:00.000Z",
  updatedAt: "2026-12-22T06:01:00.000Z",
};

const DETAIL: RoomDetail = {
  ...SUMMARY,
  messages: [MESSAGE],
  hasEarlierMessages: true,
};

function createFakeTransport(
  features: Record<string, boolean | undefined>,
  options?: { listErrorCode?: string },
): {
  transport: DaemonTransport;
  sent: unknown[];
  pushSessionMessage: (message: unknown) => void;
} {
  const sent: unknown[] = [];
  const openHandlers = new Set<() => void>();
  const messageHandlers = new Set<(data: unknown, isBinary: boolean) => void | Promise<void>>();
  const closeHandlers = new Set<(event?: unknown) => void>();
  const errorHandlers = new Set<(event?: unknown) => void>();

  const emitMessage = (text: string) => {
    queueMicrotask(() => {
      for (const handler of messageHandlers) {
        void handler(text, false);
      }
    });
  };

  const pushSessionMessage = (message: unknown) => {
    emitMessage(JSON.stringify({ type: "session", message }));
  };
  const respondToRoomRequest = (type: string, requestId: string): boolean => {
    switch (type) {
      case "room.list.request":
        pushSessionMessage({
          type: "room.list.response",
          payload: {
            requestId,
            rooms: [SUMMARY],
            nextCursor: features.roomsPagination ? "cursor_next" : null,
            error: options?.listErrorCode ? "Room name already exists" : null,
            errorCode: options?.listErrorCode ?? null,
          },
        });
        return true;
      case "room.create.request":
        pushSessionMessage({
          type: "room.create.response",
          payload: { requestId, room: DETAIL, error: null },
        });
        return true;
      case "room.inspect.request":
        pushSessionMessage({
          type: "room.inspect.response",
          payload: { requestId, room: DETAIL, error: null },
        });
        return true;
      case "room.post.request":
        pushSessionMessage({
          type: "room.post.response",
          payload: { requestId, message: MESSAGE, room: SUMMARY, error: null },
        });
        return true;
      case "room.add_member.request":
      case "room.remove_member.request":
      case "room.update.request":
      case "room.set_paused.request":
      case "room.mark_seen.request":
        pushSessionMessage({
          type: type.replace(/\.request$/, ".response"),
          payload: { requestId, room: SUMMARY, error: null },
        });
        return true;
      case "room.delete.request":
        pushSessionMessage({
          type: "room.delete.response",
          payload: { requestId, roomId: "room_1", error: null },
        });
        return true;
      default:
        return false;
    }
  };

  const transport: DaemonTransport = {
    onOpen(handler) {
      openHandlers.add(handler);
      queueMicrotask(() => handler());
      return () => openHandlers.delete(handler);
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => messageHandlers.delete(handler);
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
    send(data) {
      if (typeof data !== "string") return;
      const parsed = JSON.parse(data) as {
        type: string;
        message?: Record<string, unknown>;
      };
      sent.push(parsed);

      if (parsed.type === "hello") {
        emitMessage(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: {
                status: "server_info",
                serverId: "srv_rooms",
                version: "0.23.0",
                features,
              },
            },
          }),
        );
        return;
      }

      if (parsed.type !== "session" || !parsed.message) return;
      const requestId = parsed.message.requestId;
      if (typeof requestId !== "string") return;

      const messageType = String(parsed.message.type);
      switch (messageType) {
        case "session.events.set_subscription.request":
          pushSessionMessage({
            type: "session.events.set_subscription.response",
            payload: { requestId, subscriptionId: "sub-rooms" },
          });
          return;
        case "subscription.release.request":
          pushSessionMessage({
            type: "subscription.release.response",
            payload: {
              requestId,
              subscriptionId: String(parsed.message.subscriptionId ?? ""),
            },
          });
          return;
        default:
          respondToRoomRequest(messageType, requestId);
          return;
      }
    },
  };

  return { transport, sent, pushSessionMessage };
}

function createClient(
  features: Record<string, boolean | undefined>,
  options?: { listErrorCode?: string },
) {
  const { transport, sent, pushSessionMessage } = createFakeTransport(features, options);
  const client = new DaemonClient({
    url: "ws://127.0.0.1:6767",
    clientId: "test-rooms-client",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  return { client, sent, pushSessionMessage };
}

describe("DaemonClient rooms", () => {
  test("gates room RPCs on server_info.features.rooms", async () => {
    const { client } = createClient({});
    await client.connect();
    expect(client.supportsRooms()).toBe(false);
    await expect(client.listRooms()).rejects.toMatchObject({ code: "unsupported_capability" });
    await expect(client.createRoom({ name: "Room" })).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    await client.close();
  });

  test("sends room RPC envelopes and returns payloads", async () => {
    const { client, sent } = createClient({ rooms: true });
    await client.connect();

    expect(client.supportsRooms()).toBe(true);
    expect(await client.listRooms()).toEqual([SUMMARY]);
    expect(
      await client.createRoom({
        name: "Feature 1",
        purpose: "Wait",
        description: "Updated room notes",
        memberAgentIds: ["agent_impl"],
        dispatch: { profileId: "orchestrator-lite", workspaceId: "ws_1" },
      }),
    ).toEqual(DETAIL);
    expect(await client.inspectRoom({ roomId: "room_1", beforeSeq: 4, limit: 20 })).toEqual(DETAIL);
    expect(
      await client.updateRoom({
        roomId: "room_1",
        name: "Feature 1",
        description: "Updated room notes",
        expectedRevision: 2,
      }),
    ).toEqual(SUMMARY);
    expect(
      await client.postRoomMessage({ roomId: "room_1", text: "Start here", clientMessageId: "c1" }),
    ).toEqual({
      message: MESSAGE,
      room: SUMMARY,
    });
    expect(await client.addRoomMember({ roomId: "room_1", agentId: "agent_impl" })).toEqual(
      SUMMARY,
    );
    expect(await client.removeRoomMember({ roomId: "room_1", agentId: "agent_impl" })).toEqual(
      SUMMARY,
    );
    expect(await client.setRoomPaused({ roomId: "room_1", paused: true })).toEqual(SUMMARY);
    expect(await client.markRoomSeen({ roomId: "room_1", seq: 1 })).toEqual(SUMMARY);
    expect(await client.deleteRoom("room_1")).toBe("room_1");

    const roomRequests = sent
      .map((entry) => (entry as { message?: { type?: string } }).message?.type)
      .filter((type): type is string => typeof type === "string" && type.startsWith("room."));
    expect(roomRequests).toEqual([
      "room.list.request",
      "room.create.request",
      "room.inspect.request",
      "room.update.request",
      "room.post.request",
      "room.add_member.request",
      "room.remove_member.request",
      "room.set_paused.request",
      "room.mark_seen.request",
      "room.delete.request",
    ]);
    expect(
      sent
        .map((entry) => (entry as { message?: Record<string, unknown> }).message)
        .find((message) => message?.type === "room.create.request"),
    ).toMatchObject({
      description: "Updated room notes",
      dispatch: { profileId: "orchestrator-lite", workspaceId: "ws_1" },
    });

    await client.close();
  });

  test("uses room list pagination only when the host advertises the capability", async () => {
    const paginated = createClient({
      rooms: true,
      roomsPagination: true,
      roomsScopedEvents: true,
    });
    await paginated.client.connect();
    expect(paginated.client.supportsRoomsScopedEvents()).toBe(true);
    expect(await paginated.client.listRoomsPage({ limit: 10, cursor: "cursor_1" })).toEqual({
      rooms: [SUMMARY],
      nextCursor: "cursor_next",
    });
    expect(
      (
        paginated.sent.find(
          (entry) =>
            (entry as { message?: { type?: string } }).message?.type === "room.list.request",
        ) as { message: Record<string, unknown> }
      ).message,
    ).toMatchObject({ limit: 10, cursor: "cursor_1" });
    await paginated.client.close();

    const legacy = createClient({ rooms: true });
    await legacy.client.connect();
    expect(await legacy.client.listRoomsPage({ limit: 10, cursor: "cursor_1" })).toEqual({
      rooms: [SUMMARY],
      nextCursor: null,
    });
    expect(
      (
        legacy.sent.find(
          (entry) =>
            (entry as { message?: { type?: string } }).message?.type === "room.list.request",
        ) as { message: Record<string, unknown> }
      ).message,
    ).not.toHaveProperty("limit");
    await legacy.client.close();
  });

  test("forwards optional room error codes without dropping the legacy error", async () => {
    const { client } = createClient({ rooms: true }, { listErrorCode: "room_name_conflict" });
    await client.connect();
    await expect(client.listRooms()).rejects.toMatchObject({
      message: "Room name already exists",
      code: "room_name_conflict",
      errorCode: "room_name_conflict",
    });
    await client.close();
  });

  test("dispatches the six room events and exposes dispatch/streaming capabilities", async () => {
    const { client, pushSessionMessage } = createClient({
      rooms: true,
      roomsDispatch: true,
      roomsStreaming: true,
    });
    await client.connect();
    expect(client.supportsRoomsDispatch()).toBe(true);
    expect(client.supportsRoomsStreaming()).toBe(true);
    const events: DaemonEvent[] = [];
    const unsubscribe = client.subscribe((event) => {
      events.push(event);
    });

    pushSessionMessage({ type: "room.updated", payload: { room: SUMMARY } });
    pushSessionMessage({
      type: "room.message",
      payload: { roomId: "room_1", message: MESSAGE, room: SUMMARY },
    });
    pushSessionMessage({
      type: "room.members_updated",
      payload: { roomId: "room_1", members: [MEMBER], room: SUMMARY },
    });
    pushSessionMessage({
      type: "room.activity",
      payload: {
        roomId: "room_1",
        room: SUMMARY,
        activity: {
          roomId: "room_1",
          agentId: "agent_impl",
          handle: "impl",
          title: "Implementer",
          deliveryId: "delivery_1",
          phase: "streaming",
          text: "Working",
          updatedAt: "2026-12-22T06:02:00.000Z",
        },
      },
    });
    pushSessionMessage({
      type: "room.mention",
      payload: { roomId: "room_1", room: { ...SUMMARY, unreadMentionCount: 1 }, message: MESSAGE },
    });
    pushSessionMessage({ type: "room.deleted", payload: { roomId: "room_1" } });

    const eventTypes = () => events.map((event) => event.type);
    await expect
      .poll(eventTypes)
      .toEqual([
        "room.updated",
        "room.message",
        "room.members_updated",
        "room.activity",
        "room.mention",
        "room.deleted",
      ]);
    unsubscribe();
    await client.close();
  });

  test("routes room events through owned explicit subscriptions", async () => {
    const { client, pushSessionMessage } = createClient({
      rooms: true,
      ownedSubscriptions: true,
    });
    await client.connect();
    const observation = client.observeEvents(["room.message"]);
    const updates: unknown[] = [];
    observation.subscribe({
      snapshot: () => {},
      update: (message) => updates.push(message),
    });
    await observation.ready;

    pushSessionMessage({
      type: "room.message",
      payload: {
        subscriptionId: "sub-rooms",
        roomId: "room_1",
        message: MESSAGE,
        room: SUMMARY,
      },
    });

    await expect.poll(() => updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      type: "room.message",
      payload: { subscriptionId: "sub-rooms", roomId: "room_1" },
    });
    await observation.release();
    await client.close();
  });
});
