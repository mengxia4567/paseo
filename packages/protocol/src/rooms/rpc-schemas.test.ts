import { describe, expect, test } from "vitest";
import {
  RoomCreateRequestSchema,
  RoomInspectResponseSchema,
  RoomPostRequestSchema,
  RoomUpdatedMessageSchema,
} from "./rpc-schemas.js";
import { ServerInfoStatusPayloadSchema } from "../messages.js";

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
        type: "room/create.request",
        requestId: "req-1",
        name: "团队协作",
        purpose: "不限制成员",
        memberAgentIds: names,
      }).memberAgentIds,
    ).toEqual(names);

    expect(
      RoomPostRequestSchema.parse({
        type: "room/post.request",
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
      type: "room/inspect.response",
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
        features: { rooms: true },
      }).features?.rooms,
    ).toBe(true);
  });
});
