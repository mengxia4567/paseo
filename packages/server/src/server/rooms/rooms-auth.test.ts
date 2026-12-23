import type { RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import type { SessionOutboundMessage } from "../messages.js";
import { describe, expect, test } from "vitest";
import {
  requiredPermissionForInbound,
  requiredPermissionForOutbound,
} from "../authorization/operation-permissions.js";
import { SessionAuthorization } from "../authorization/index.js";
import { INBOUND_SCOPE_CHECKERS } from "../session/session-scope-guard.js";

const now = "2026-12-22T08:00:00.000Z";
const summary: RoomSummary = {
  id: "room-1",
  name: "Auth room",
  purpose: null,
  paused: "none",
  members: [],
  unreadMentionCount: 0,
  lastMessage: null,
  createdAt: now,
  updatedAt: now,
};
const message: RoomMessage = {
  id: "msg-1",
  roomId: "room-1",
  seq: 1,
  author: { kind: "human" },
  text: "hello",
  createdAt: now,
};

describe("native room authorization", () => {
  test("maps room requests and responses to workspace read/write/manage permissions", () => {
    expect(requiredPermissionForInbound("room.list.request")).toBe("workspace.read");
    expect(requiredPermissionForInbound("room.inspect.request")).toBe("workspace.read");
    expect(requiredPermissionForInbound("room.create.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("room.update.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("room.post.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("room.add_member.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("room.remove_member.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("room.set_paused.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("room.mark_seen.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("room.delete.request")).toBe("workspace.manage");
  });

  test("denies mutations for readers and deletes for writers", () => {
    const reader = new SessionAuthorization(["workspace.read"]);
    expect(reader.allowsInbound({ type: "room.list.request" })).toBe(true);
    expect(reader.allowsInbound({ type: "room.inspect.request" })).toBe(true);
    expect(reader.allowsInbound({ type: "room.post.request" })).toBe(false);
    expect(reader.allowsInbound({ type: "room.update.request" })).toBe(false);
    expect(reader.allowsInbound({ type: "room.delete.request" })).toBe(false);
    expect(
      reader.allowsOutbound({
        type: "room.message",
        payload: { roomId: "room-1", message, room: summary },
      }),
    ).toBe(true);

    const writer = new SessionAuthorization(["workspace.read", "workspace.write"]);
    expect(writer.allowsInbound({ type: "room.post.request" })).toBe(true);
    expect(writer.allowsInbound({ type: "room.update.request" })).toBe(true);
    expect(writer.allowsInbound({ type: "room.delete.request" })).toBe(false);

    const manager = new SessionAuthorization([
      "workspace.read",
      "workspace.write",
      "workspace.manage",
    ]);
    expect(manager.allowsInbound({ type: "room.delete.request" })).toBe(true);
  });

  test("routes room events with read permission and keeps scope guard entries exhaustive", () => {
    const events: SessionOutboundMessage[] = [
      { type: "room.updated", payload: { room: summary } },
      { type: "room.message", payload: { roomId: "room-1", message, room: summary } },
      {
        type: "room.members_updated",
        payload: { roomId: "room-1", members: [], room: summary },
      },
      {
        type: "room.activity",
        payload: {
          roomId: "room-1",
          room: summary,
          activity: {
            roomId: "room-1",
            agentId: "agent-1",
            handle: "impl",
            title: "Impl",
            phase: "thinking",
            updatedAt: now,
          },
        },
      },
      {
        type: "room.mention",
        payload: { roomId: "room-1", room: summary, message },
      },
      { type: "room.deleted", payload: { roomId: "room-1" } },
    ];
    for (const event of events) {
      expect(requiredPermissionForOutbound(event)).toBe("workspace.read");
    }
    expect(INBOUND_SCOPE_CHECKERS["room.list.request"]).toBe("unrestricted");
    for (const type of [
      "room.inspect.request",
      "room.create.request",
      "room.update.request",
      "room.post.request",
      "room.add_member.request",
      "room.remove_member.request",
      "room.set_paused.request",
      "room.mark_seen.request",
      "room.delete.request",
    ] as const) {
      expect(typeof INBOUND_SCOPE_CHECKERS[type]).toBe("function");
    }
  });
});
