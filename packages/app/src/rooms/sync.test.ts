import { describe, expect, test, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { RoomDetail, RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import { clearHostRooms, getRoomDetail } from "./store";
import { loadEarlierRoomMessages, openRoomDetail, ROOM_MESSAGE_PAGE_SIZE } from "./sync";

const message = (seq: number): RoomMessage => ({
  id: `msg_${seq}`,
  roomId: "room_1",
  seq,
  author: { kind: "human" },
  text: `Message ${seq}`,
  createdAt: `2026-12-22T06:${String(seq).padStart(2, "0")}:00.000Z`,
});

const summary: RoomSummary = {
  id: "room_1",
  name: "Feature 1",
  purpose: null,
  paused: "none",
  members: [],
  unreadMentionCount: 1,
  lastMessage: message(40),
  createdAt: "2026-12-22T06:00:00.000Z",
  updatedAt: "2026-12-22T06:40:00.000Z",
};

describe("room transcript sync", () => {
  test("loads the latest page on open and prepends an earlier page", async () => {
    const serverId = "srv_sync_test";
    const firstPage: RoomDetail = {
      ...summary,
      messages: [message(40)],
      hasEarlierMessages: true,
    };
    const earlierPage: RoomDetail = {
      ...summary,
      messages: [message(1)],
      hasEarlierMessages: false,
    };
    const inspectRoom = vi.fn().mockResolvedValueOnce(firstPage).mockResolvedValueOnce(earlierPage);
    const markRoomSeen = vi.fn().mockResolvedValue({ ...summary, unreadMentionCount: 0 });
    const client = { inspectRoom, markRoomSeen } as unknown as DaemonClient;

    try {
      await openRoomDetail({ client, serverId, roomId: "room_1" });
      expect(inspectRoom).toHaveBeenCalledWith({
        roomId: "room_1",
        limit: ROOM_MESSAGE_PAGE_SIZE,
      });
      expect(markRoomSeen).toHaveBeenCalledWith({ roomId: "room_1", seq: 40 });
      expect(getRoomDetail(serverId, "room_1")?.room?.messages.map((entry) => entry.seq)).toEqual([
        40,
      ]);

      await loadEarlierRoomMessages({ client, serverId, roomId: "room_1" });
      expect(inspectRoom).toHaveBeenLastCalledWith({
        roomId: "room_1",
        beforeSeq: 40,
        limit: ROOM_MESSAGE_PAGE_SIZE,
      });
      expect(getRoomDetail(serverId, "room_1")?.room).toMatchObject({
        messages: [message(1), message(40)],
        hasEarlierMessages: false,
      });
    } finally {
      clearHostRooms(serverId);
    }
  });
});
