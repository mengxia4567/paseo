import { describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@getpaseo/protocol/notification-preferences";
import type { RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import { deliverRoomMentionNotification } from "./notifications";
import { setViewingRoom } from "./viewing";

vi.mock("@/utils/app-visibility", () => ({
  getIsAppActivelyVisible: () => true,
}));

const room: RoomSummary = {
  id: "room_1",
  name: "Feature 1",
  purpose: null,
  paused: "none",
  members: [],
  unreadMentionCount: 1,
  lastMessage: null,
  createdAt: "2026-12-22T06:00:00.000Z",
  updatedAt: "2026-12-22T06:01:00.000Z",
};

const message: RoomMessage = {
  id: "msg_1",
  roomId: "room_1",
  seq: 1,
  author: { kind: "human" },
  text: "Please look at @impl",
  createdAt: "2026-12-22T06:01:00.000Z",
};

describe("room mention notifications", () => {
  it("sends a notification when the room is not being viewed", () => {
    setViewingRoom(null, null);
    const sendNotification = vi.fn();
    expect(
      deliverRoomMentionNotification({
        serverId: "host",
        room,
        message,
        preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: true, hidePreviews: false },
        sendNotification,
        title: "Mentioned in Feature 1",
        hiddenBody: "You were mentioned in a room",
      }),
    ).toBe(true);
    expect(sendNotification).toHaveBeenCalledWith({
      title: "Mentioned in Feature 1",
      body: "Please look at @impl",
      data: { kind: "room", serverId: "host", roomId: "room_1" },
    });
  });

  it("hides the preview body and skips the open room", () => {
    const sendNotification = vi.fn();
    expect(
      deliverRoomMentionNotification({
        serverId: "host",
        room,
        message,
        preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: true, hidePreviews: true },
        sendNotification,
        title: "Mentioned in Feature 1",
        hiddenBody: "You were mentioned in a room",
      }),
    ).toBe(true);
    expect(sendNotification.mock.calls[0]?.[0].body).toBe("You were mentioned in a room");

    setViewingRoom("host", "room_1");
    expect(
      deliverRoomMentionNotification({
        serverId: "host",
        room,
        message,
        preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: true, hidePreviews: false },
        sendNotification,
        title: "Mentioned in Feature 1",
        hiddenBody: "You were mentioned in a room",
      }),
    ).toBe(false);
    setViewingRoom(null, null);
  });
});
