import { describe, expect, test } from "vitest";
import {
  RoomActivityMessageSchema,
  RoomCreateRequestSchema,
  RoomDeletedMessageSchema,
  RoomInspectResponseSchema,
  RoomListResponseSchema,
  RoomMembersUpdatedMessageSchema,
  RoomMentionMessageSchema,
  RoomMessageMessageSchema,
  RoomPostRequestSchema,
  RoomUpdateRequestSchema,
  RoomUpdateResponseSchema,
  RoomUpdatedMessageSchema,
} from "./rpc-schemas.js";
import {
  MutableDaemonToolGroupsSchema,
  ServerInfoStatusPayloadSchema,
  SessionEventSubscriptionSchema,
} from "../messages.js";
import { DEFAULT_DAEMON_TOOL_GROUPS } from "../tool-groups.js";

const room = {
  id: "room-1",
  name: "需求 1 · 依赖需求 2",
  purpose: "等需求 2 的接口稳定后调整映射。",
  paused: "none" as const,
  members: [
    {
      agentId: "agent-1",
      handle: "impl",
      title: "实现工程师",
      joinedAt: "2026-12-22T08:00:00.000Z",
    },
  ],
  unreadMentionCount: 1,
  lastMessage: null,
  createdAt: "2026-12-22T08:00:00.000Z",
  updatedAt: "2026-12-22T08:01:00.000Z",
};

describe("native room protocol", () => {
  test("accepts room create requests with arbitrary member lists and long text", () => {
    const names = Array.from({ length: 60 }, (_, index) => `agent-${index}`);
    expect(
      RoomCreateRequestSchema.parse({
        type: "room.create.request",
        requestId: "req-1",
        name: "团队协作",
        purpose: "不限制成员",
        memberAgentIds: names,
      }).memberAgentIds,
    ).toEqual(names);

    expect(
      RoomPostRequestSchema.parse({
        type: "room.post.request",
        requestId: "req-2",
        roomId: "room-1",
        text: "字".repeat(12_000),
      }).text,
    ).toHaveLength(12_000);
  });

  test("accepts room detail and update payloads without a member cap", () => {
    const members = Array.from({ length: 80 }, (_, index) => ({
      agentId: `agent-${index}`,
      handle: `agent-${index}`,
      title: `会话 ${index}`,
      joinedAt: "2026-12-22T08:00:00.000Z",
    }));
    const parsed = RoomInspectResponseSchema.parse({
      type: "room.inspect.response",
      payload: {
        requestId: "req-3",
        room: {
          ...room,
          members,
          messages: [],
          hasEarlierMessages: false,
        },
        error: null,
      },
    });
    expect(parsed.payload.room?.members).toHaveLength(80);

    expect(
      RoomUpdatedMessageSchema.parse({
        type: "room.updated",
        payload: { room: { ...room, members } },
      }).payload.room.members,
    ).toHaveLength(80);
  });

  test("preserves the owned-subscription id on every room event", () => {
    const message = {
      id: "msg-1",
      roomId: "room-1",
      seq: 1,
      author: { kind: "human" as const },
      text: "Hello",
      createdAt: "2026-12-22T08:00:00.000Z",
    };
    const parsed = [
      RoomUpdatedMessageSchema.parse({
        type: "room.updated",
        payload: { subscriptionId: "sub-1", room },
      }),
      RoomMessageMessageSchema.parse({
        type: "room.message",
        payload: { subscriptionId: "sub-1", roomId: room.id, message, room },
      }),
      RoomMembersUpdatedMessageSchema.parse({
        type: "room.members_updated",
        payload: {
          subscriptionId: "sub-1",
          roomId: room.id,
          members: room.members,
          room,
        },
      }),
      RoomMentionMessageSchema.parse({
        type: "room.mention",
        payload: { subscriptionId: "sub-1", roomId: room.id, room, message },
      }),
      RoomDeletedMessageSchema.parse({
        type: "room.deleted",
        payload: { subscriptionId: "sub-1", roomId: room.id },
      }),
    ];
    expect(parsed.map((event) => event.payload.subscriptionId)).toEqual([
      "sub-1",
      "sub-1",
      "sub-1",
      "sub-1",
      "sub-1",
    ]);
  });

  test("gates native rooms behind an optional server feature flag", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {},
      }).features?.rooms,
    ).toBeUndefined();
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {
          rooms: true,
          roomsPagination: true,
          roomsScopedEvents: true,
          roomsDispatch: true,
          roomsStreaming: true,
        },
      }).features?.rooms,
    ).toBe(true);
  });

  test("accepts room description, dispatch, update, correlation, and activity extensions", () => {
    const created = RoomCreateRequestSchema.parse({
      type: "room.create.request",
      requestId: "create",
      name: "Extended room",
      description: "Room notes",
      memberAgentIds: ["agent-1"],
      dispatch: { profileId: "orchestrator-lite", workspaceId: "workspace-1" },
    });
    expect(created.dispatch?.workspaceId).toBe("workspace-1");

    const update = RoomUpdateRequestSchema.parse({
      type: "room.update.request",
      requestId: "update",
      roomId: room.id,
      name: "Renamed room",
      description: "Updated notes",
      expectedRevision: 4,
    });
    expect(update.expectedRevision).toBe(4);

    const updatedRoom = {
      ...room,
      description: "Updated notes",
      descriptionUpdatedAt: room.updatedAt,
      descriptionUpdatedBy: "human",
    };
    expect(
      RoomUpdateResponseSchema.parse({
        type: "room.update.response",
        payload: { requestId: "update", room: updatedRoom, error: null },
      }).payload.room?.description,
    ).toBe("Updated notes");

    const inspect = RoomInspectResponseSchema.parse({
      type: "room.inspect.response",
      payload: {
        requestId: "inspect",
        room: {
          ...updatedRoom,
          members: [{ ...room.members[0], role: "dispatch" }],
          messages: [
            {
              id: "msg-1",
              roomId: room.id,
              seq: 2,
              author: { kind: "agent", agentId: "agent-1", handle: "impl", title: "Impl" },
              text: "Done",
              createdAt: room.updatedAt,
              replyToSeq: 1,
              deliveryId: "delivery-1",
            },
          ],
          hasEarlierMessages: false,
          activities: [
            {
              roomId: room.id,
              agentId: "agent-1",
              handle: "impl",
              title: "Impl",
              deliveryId: "delivery-2",
              replyToSeq: 2,
              phase: "streaming",
              text: "Working",
              updatedAt: room.updatedAt,
            },
          ],
        },
        error: null,
      },
    });
    expect(inspect.payload.room?.members[0]?.role).toBe("dispatch");
    expect(inspect.payload.room?.messages[0]?.deliveryId).toBe("delivery-1");
    expect(inspect.payload.room?.activities?.[0]?.phase).toBe("streaming");

    expect(
      RoomActivityMessageSchema.parse({
        type: "room.activity",
        payload: {
          roomId: room.id,
          room: updatedRoom,
          activity: inspect.payload.room!.activities![0]!,
        },
      }).payload.activity.text,
    ).toBe("Working");
  });

  test("accepts remediation optional fields while keeping legacy payloads valid", () => {
    const legacy = RoomInspectResponseSchema.parse({
      type: "room.inspect.response",
      payload: {
        requestId: "legacy",
        room: { ...room, messages: [], hasEarlierMessages: false },
        error: "Room not found",
      },
    });
    expect(legacy.payload.room?.revision).toBeUndefined();
    expect(legacy.payload.errorCode).toBeUndefined();

    const modern = RoomInspectResponseSchema.parse({
      type: "room.inspect.response",
      payload: {
        requestId: "modern",
        room: {
          ...room,
          revision: 4,
          messages: [
            {
              id: "sys-1",
              roomId: room.id,
              seq: 1,
              author: { kind: "system" },
              text: "Room created.",
              createdAt: room.createdAt,
              systemEvent: { code: "room_created" },
            },
          ],
          hasEarlierMessages: false,
          earlierCount: 0,
          readMode: "unread",
          hasMoreUnread: true,
          readCursor: 3,
        },
        error: null,
        errorCode: null,
      },
    });
    expect(modern.payload.room).toMatchObject({
      revision: 4,
      earlierCount: 0,
      readMode: "unread",
      hasMoreUnread: true,
      readCursor: 3,
      messages: [{ systemEvent: { code: "room_created" } }],
    });

    const futureEvent = RoomInspectResponseSchema.parse({
      type: "room.inspect.response",
      payload: {
        requestId: "future",
        room: {
          ...room,
          messages: [
            {
              id: "sys-future",
              roomId: room.id,
              seq: 1,
              author: { kind: "system" },
              text: "Future event.",
              createdAt: room.createdAt,
              systemEvent: { code: "future_room_event", params: { count: 1 } },
            },
          ],
          hasEarlierMessages: false,
        },
        error: null,
      },
    });
    expect(futureEvent.payload.room?.messages[0]?.systemEvent).toEqual({
      code: "future_room_event",
      params: { count: 1 },
    });

    const list = RoomListResponseSchema.parse({
      type: "room.list.response",
      payload: {
        requestId: "list",
        rooms: [room],
        nextCursor: "v1:cursor",
        error: null,
      },
    });
    expect(list.payload.nextCursor).toBe("v1:cursor");
  });

  test("advertises the rooms tool group and room event subscriptions", () => {
    expect(DEFAULT_DAEMON_TOOL_GROUPS.rooms).toBe(true);
    expect(MutableDaemonToolGroupsSchema.parse({ rooms: false }).rooms).toBe(false);
    for (const event of [
      "room.updated",
      "room.message",
      "room.members_updated",
      "room.activity",
      "room.mention",
      "room.deleted",
    ]) {
      expect(SessionEventSubscriptionSchema.parse(event)).toBe(event);
    }
  });
});
